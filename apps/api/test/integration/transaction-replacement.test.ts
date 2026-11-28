import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Test } from "@nestjs/testing";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { configureApp } from "../../src/app.setup.js";
import { UsersService } from "../../src/auth/users.service.js";
import { readEnv, type AppEnv } from "../../src/config/env.js";
import { ENV } from "../../src/config/tokens.js";
import { PrismaService } from "../../src/prisma/prisma.service.js";
import { SetupService } from "../../src/setup/setup.service.js";
import { createTempDatabase, type TempDatabase } from "./support/temp-database.js";

const PASSWORD = "une phrase de passe correcte";

interface Session {
  cookie: string;
  csrf: string;
}
type Method = "GET" | "POST" | "PATCH" | "DELETE";

function multipart(files: { name: string; content: Buffer }[], fields: Record<string, string> = {}) {
  const boundary = `----cotiasso${randomUUID()}`;
  const chunks: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const file of files) {
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      file.content,
      Buffer.from("\r\n"),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

function ofx(lines: { fitId: string; date: string; amount: string; name: string }[]): Buffer {
  const body = lines.map((l) => `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${l.date.replaceAll("-", "")}<TRNAMT>${l.amount}<FITID>${l.fitId}<NAME>${l.name}</STMTTRN>`).join("");
  return Buffer.from(
    `OFXHEADER:100\nDATA:OFXSGML\nCHARSET:1252\n\n<OFX><SIGNONMSGSRSV1><SONRS><STATUS><CODE>0</STATUS></SONRS></SIGNONMSGSRSV1><BANKMSGSRSV1><STMTTRNRS><STATUS><CODE>0</STATUS><STMTRS><CURDEF>EUR<BANKACCTFROM><BANKID>1<ACCTID>00099887766</BANKACCTFROM><BANKTRANLIST><DTSTART>20260101<DTEND>20261231${body}</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
    "latin1",
  );
}

describe("Remplacer une saisie en double par la ligne de la banque (ADR 0037, base vierge)", () => {
  let db: TempDatabase;
  let storageDir: string;
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let users: UsersService;
  let treasurer: Session;
  let reader: Session;
  let bankId: string;
  let outCategory: string;
  let inCategory: string;
  let counter = 0;

  const call = (method: Method, url: string, session?: Session, payload?: unknown) =>
    app.inject({
      method,
      url,
      remoteAddress: `198.51.100.${Math.floor(Math.random() * 250) + 1}`,
      headers: { ...(session && { cookie: session.cookie, "x-csrf-token": session.csrf }) },
      ...(payload !== undefined && { payload: payload as object }),
    });
  const upload = (url: string, fields: Record<string, string>, files: { name: string; content: Buffer }[]) => {
    const { payload, contentType } = multipart(files, fields);
    return app.inject({ method: "POST", url, payload, remoteAddress: "198.51.100.7", headers: { "content-type": contentType, cookie: treasurer.cookie, "x-csrf-token": treasurer.csrf } });
  };
  const ok = async (method: Method, url: string, payload?: unknown, status?: number) => {
    const response = await call(method, url, treasurer, payload);
    if (status) expect(response.statusCode, response.body).toBe(status);
    else expect(response.statusCode, response.body).toBeLessThan(300);
    return response.statusCode === 204 ? null : response.json();
  };
  const userWith = async (roleKey: string): Promise<Session> => {
    const email = `p-${randomUUID()}@test.invalid`;
    const user = await users.createUser({ email, displayName: "T", password: PASSWORD });
    const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    await prisma.roleAssignment.create({ data: { userId: user.id, roleId: role.id } });
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email, password: PASSWORD }, remoteAddress: "198.51.100.8" });
    return { cookie: String(login.headers["set-cookie"]).split(";")[0]!, csrf: login.json().csrfToken };
  };
  const sqlError = async (statement: string) => {
    try {
      await prisma.$executeRawUnsafe(statement);
    } catch (error) {
      return String((error as Error).message) + String((error as { cause?: unknown }).cause ?? "");
    }
    return null;
  };

  /** Saisie guidée (enregistrée dans les comptes, sauf `post: false`). */
  const manual = async (date: string, amount: string, extra: Record<string, unknown> = {}) => {
    const direction = amount.startsWith("-") ? "OUT" : "IN";
    return (await ok("POST", "/guided-operations", {
      financialAccountId: bankId, direction, amount: amount.replace("-", ""), date, label: "Gestion de compte",
      categoryId: direction === "OUT" ? outCategory : inCategory, ...extra,
    })) as { transactionId: string; entryId: string };
  };
  /** Ligne réellement importée d'un relevé OFX (créée même si elle ressemble à une saisie). */
  const imported = async (date: string, amount: string) => {
    const fitId = `F${++counter}`;
    const analysis = await upload(`/financial-accounts/${bankId}/imports`, {}, [{ name: `${fitId}.ofx`, content: ofx([{ fitId, date, amount, name: "BOUQUET LIBERTE" }]) }]);
    expect(analysis.statusCode, analysis.body).toBe(201);
    const decisions = analysis.json().lines.filter((l: { status: string }) => l.status === "PROBABLE_MATCH").map((l: { id: string }) => ({ lineId: l.id, action: "CREATE" }));
    await ok("POST", `/imports/${analysis.json().id}/commit`, { decisions });
    return (await prisma.transaction.findFirstOrThrow({ where: { externalId: fitId } })).id;
  };
  const preview = (source: string, target: string) => ok("GET", `/transactions/${source}/replacement-preview?targetId=${target}`);
  const replace = (source: string, target: string, status = 200) => ok("POST", `/transactions/${source}/replace`, { targetId: target }, status);
  const balances = async () => (await ok("GET", `/financial-accounts/${bankId}`)).balances as { computed: string; accounting: string };
  const listed = async () => ((await ok("GET", `/financial-accounts/${bankId}/transactions?limit=200`)).transactions as { id: string }[]).map((t) => t.id);
  const entry = (id: string) => prisma.journalEntry.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { position: "asc" }, include: { allocations: true } }, reversedBy: true } });
  const activeEntry = async (transactionId: string) => (await prisma.treasuryMatch.findFirstOrThrow({ where: { transactionId, status: "ACTIVE" } })).entryId;
  const cents = (value: string) => Math.round(Number(value) * 100);
  /** Variation des deux soldes pendant `work` : les scénarios partagent le même compte. */
  const moved = async (work: () => Promise<unknown>) => {
    const before = await balances();
    await work();
    const after = await balances();
    return { computed: (cents(after.computed) - cents(before.computed)) / 100, accounting: (cents(after.accounting) - cents(before.accounting)) / 100 };
  };

  beforeAll(async () => {
    db = await createTempDatabase();
    storageDir = await mkdtemp(join(tmpdir(), "cotiasso-e2e-replace-"));
    const env: AppEnv = { ...readEnv(), databaseUrl: db.url, cookieSecure: true, documentsDir: storageDir };
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(ENV).useValue(env).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await configureApp(app, env);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
    users = app.get(UsersService);
    const token = (await app.get(SetupService).ensureToken())!;
    await app.inject({ method: "POST", url: "/setup", payload: { token, email: "admin@asso.test", displayName: "Admin", password: PASSWORD } });
    await prisma.role.updateMany({ data: { requiresMfa: false } });
    treasurer = await userWith("treasurer");
    reader = await userWith("reader");

    await prisma.settingsVersion.create({ data: { section: "accounting", payload: { projectRequired: true } } });
    await ok("POST", "/starter-template");
    await ok("POST", "/fiscal-years", { label: "2025", start: "2025-01-01", end: "2025-12-31" });
    await ok("POST", "/fiscal-years", { label: "2026", start: "2026-01-01", end: "2026-12-31" });
    const accounts = (await ok("GET", "/accounts")) as { id: string; number: string }[];
    bankId = (await ok("POST", "/financial-accounts", { name: "Caisse d'épargne", type: "BANK", accountId: accounts.find((a) => a.number === "512")!.id, openedOn: "2025-01-01", openingBalance: "1000.00" })).id;
    const categories = (await ok("GET", "/operation-categories")) as { id: string; label: string; direction: string }[];
    outCategory = categories.find((c) => c.direction === "OUT" && c.label === "Frais bancaires")!.id;
    inCategory = categories.find((c) => c.direction === "IN")!.id;
  }, 90_000);

  afterAll(async () => {
    await app.close();
    await db.drop();
    await rm(storageDir, { recursive: true, force: true });
  });

  it("saisie du 27/11 comptabilisée, banque au 12/11 : une seule ligne reste, les comptes suivent la date de la banque", async () => {
    const saisie = await manual("2026-11-27", "-6.29");
    const bank = await imported("2026-11-12", "-6.29");
    const before = await balances();

    const candidates = await ok("GET", `/transactions/${saisie.transactionId}/replacement-candidates`);
    expect(candidates[0]).toMatchObject({ id: bank, sameAmount: true, accounting: "NONE", operationDate: "2026-11-12" });
    const plan = await preview(saisie.transactionId, bank);
    expect(plan).toMatchObject({ accounting: "REPOST", blockers: [] });
    expect(plan.consequences.join(" ")).toContain("12/11/2026");
    expect((await balances()).computed).toBe(before.computed); // l'aperçu n'écrit rien

    const change = await moved(async () => {
      const done = await replace(saisie.transactionId, bank);
      expect(done).toMatchObject({ accounting: "REPOST", transaction: { id: bank, operationDate: "2026-11-12", amount: "-6.29", accounting: "POSTED", label: "BOUQUET LIBERTE" } });
    });
    expect(change).toEqual({ computed: 6.29, accounting: 0 });
    expect(await listed()).toContain(bank);
    expect(await listed()).not.toContain(saisie.transactionId);

    const old = await entry(saisie.entryId);
    expect(old.status).toBe("REVERSED");
    expect(old.reversedBy!.date.toISOString().slice(0, 10)).toBe("2026-11-27");
    const next = await entry(await activeEntry(bank));
    expect(next).toMatchObject({ status: "POSTED", label: "Gestion de compte" });
    expect(next.date.toISOString().slice(0, 10)).toBe("2026-11-12");
    expect(next.lines.flatMap((l) => l.allocations).map((a) => a.amount.toFixed(2))).toEqual(["6.29"]);
    expect((await ok("GET", "/overview")).recent.map((r: { id: string }) => r.id)).not.toContain(saisie.transactionId);
    expect(await prisma.auditEvent.count({ where: { action: "transaction.replaced", objectId: saisie.transactionId } })).toBe(1);

    // La saisie remplacée est introuvable et figée, y compris par SQL direct.
    for (const [method, url, body] of [
      ["PATCH", `/transactions/${saisie.transactionId}`, { version: 99, label: "x" }],
      ["DELETE", `/transactions/${saisie.transactionId}`, undefined],
      ["POST", `/transactions/${saisie.transactionId}/book`, { categoryId: outCategory }],
      ["POST", `/transactions/${saisie.transactionId}/replace`, { targetId: bank }],
    ] as const) {
      expect((await call(method, url, treasurer, body)).statusCode, url).toBe(404);
    }
    expect(await sqlError(`UPDATE "Transaction" SET "label" = 'x' WHERE id = '${saisie.transactionId}'`)).toContain("remplac");
    expect(await sqlError(`DELETE FROM "Transaction" WHERE id = '${saisie.transactionId}'`)).not.toBeNull();
    expect(
      await sqlError(`INSERT INTO "TreasuryMatch" (id, "transactionId", "entryId", "financialAccountId") VALUES ('${randomUUID()}', '${saisie.transactionId}', '${next.id}', '${bankId}')`),
    ).toContain("remplac");
  });

  it("même date et même montant : l'écriture est rattachée telle quelle, sans écriture supplémentaire", async () => {
    const saisie = await manual("2026-03-02", "-11.00");
    const bank = await imported("2026-03-02", "-11.00");
    const count = await prisma.journalEntry.count();
    expect((await replace(saisie.transactionId, bank)).accounting).toBe("RELINK");
    expect(await prisma.journalEntry.count()).toBe(count);
    expect(await activeEntry(bank)).toBe(saisie.entryId);
  });

  it("les deux déjà comptabilisées : seule l'écriture de la saisie est contrepassée", async () => {
    const saisie = await manual("2026-04-27", "-12.00");
    const bank = await imported("2026-04-12", "-12.00");
    const own = await ok("POST", `/transactions/${bank}/book`, { categoryId: outCategory });
    const change = await moved(async () => expect((await replace(saisie.transactionId, bank)).accounting).toBe("REVERSE_DUPLICATE"));
    expect(change).toEqual({ computed: 12, accounting: 12 });
    expect(await activeEntry(bank)).toBe(own.entryId);
    expect((await entry(saisie.entryId)).status).toBe("REVERSED");
  });

  it("montant différent : le montant de la banque est retenu", async () => {
    const saisie = await manual("2026-05-27", "-20.00");
    const bank = await imported("2026-05-12", "-21.50");
    const change = await moved(() => replace(saisie.transactionId, bank));
    expect(change).toEqual({ computed: 20, accounting: -1.5 });
    const next = await entry(await activeEntry(bank));
    expect(next.lines.map((l) => [l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([["0.00", "21.50"], ["21.50", "0.00"]]);
    expect(next.lines[1]!.allocations[0]!.amount.toFixed(2)).toBe("21.50");
  });

  it("brouillon : il prend la date et le montant de la banque et remplace le brouillon de la ligne importée", async () => {
    const saisie = await manual("2026-06-27", "-30.00", { post: false });
    const bank = await imported("2026-06-12", "-31.00");
    expect((await replace(saisie.transactionId, bank)).accounting).toBe("REDATE_DRAFT");
    const draft = await entry(saisie.entryId);
    expect(draft.status).toBe("DRAFT");
    expect(draft.date.toISOString().slice(0, 10)).toBe("2026-06-12");
    expect(draft.lines[0]!.credit.toFixed(2)).toBe("31.00");
    expect(await activeEntry(bank)).toBe(saisie.entryId);

    // Brouillon côté banque, saisie comptabilisée : l'écriture comptabilisée l'emporte.
    const posted = await manual("2026-06-28", "-32.00");
    const other = await imported("2026-06-14", "-32.00");
    const bankDraft = await ok("POST", `/transactions/${other}/book`, { categoryId: outCategory, post: false });
    expect((await replace(posted.transactionId, other)).accounting).toBe("REPOST");
    expect(await prisma.journalEntry.findUnique({ where: { id: bankDraft.entryId } })).toBeNull();
  });

  it("saisie jamais enregistrée : aucune écriture, le classement et la pièce jointe suivent", async () => {
    const account = (await prisma.operationCategory.findUniqueOrThrow({ where: { id: outCategory } })).accountId;
    const id = (await ok("POST", `/financial-accounts/${bankId}/transactions`, { operationDate: "2026-07-27", amount: "-7.00", label: "Saisie", counterpartAccountId: account })).id;
    const doc = await upload("/documents", { title: "Facture", category: "facture", links: JSON.stringify([{ objectType: "transaction", objectId: id }]) }, [{ name: "f.pdf", content: Buffer.from(`%PDF-1.7\n${"x".repeat(100)}`) }]);
    expect(doc.statusCode, doc.body).toBe(201);
    const bank = await imported("2026-07-12", "-7.00");
    const count = await prisma.journalEntry.count();
    const done = await replace(id, bank);
    expect(done).toMatchObject({ accounting: "UNCHANGED", transaction: { counterpartAccountId: account, accounting: "NONE" } });
    expect(await prisma.journalEntry.count()).toBe(count);
    expect((await prisma.documentLink.findMany({ where: { objectId: { in: [id, bank] } } })).map((l) => l.objectId)).toEqual([bank]);
  });

  it("une cotisation, un engagement et une dépense de subvention suivent la ligne de la banque", async () => {
    const member = (await ok("POST", "/members", { firstName: "Daniel", lastName: "Test" })).id;
    const campaign = (await ok("POST", "/campaigns", { name: "2026", startsOn: "2026-01-01", endsOn: "2026-12-31", effectiveMode: "PAYMENT" })).id;
    const tariff = (await ok("POST", `/campaigns/${campaign}/tariffs`, { label: "Plein", amount: "30.00" })).tariffs[0].id;
    const created = await ok("POST", `/campaigns/${campaign}/memberships`, { memberId: member, tariffId: tariff });
    const membership = (created.membership ?? created).id as string;
    const received = await manual("2026-08-27", "30.00");
    await ok("POST", `/memberships/${membership}/allocations`, { transactionId: received.transactionId, amount: "30.00" });
    const bankIn = await imported("2026-08-12", "30.00");
    await replace(received.transactionId, bankIn);
    const allocations = await prisma.paymentAllocation.findMany({ where: { membershipId: membership, cancelledAt: null } });
    expect(allocations.map((a) => a.transactionId)).toEqual([bankIn]);
    const effective = await prisma.membership.findUniqueOrThrow({ where: { id: membership } });
    expect(effective.status).toBe("EFFECTIVE");
    expect(effective.effectiveOn!.toISOString().slice(0, 10)).toBe("2026-08-12");

    const project = (await ok("POST", "/projects", { code: "FETE", name: "Fête" })).id;
    const commitment = (await ok("POST", `/projects/${project}/commitments`, { label: "Devis", amount: "40.00", committedOn: "2026-08-01" })).id;
    const funder = (await ok("POST", "/funders", { name: "Région", type: "LOCAL_AUTHORITY" })).id;
    const grant = (await ok("POST", "/grants", { funderId: funder, title: "Aide", requestedAmount: "100.00", allocations: [{ projectId: project, amount: "100.00" }] })).id;
    await ok("POST", `/grants/${grant}/grant`, { grantedAmount: "100.00", decidedOn: "2026-03-15" });
    const spent = await manual("2026-09-27", "-40.00", { projectId: project });
    await ok("POST", `/commitments/${commitment}/settle`, { entryId: spent.entryId });
    const expense = (await entry(spent.entryId)).lines.flatMap((l) => l.allocations)[0]!.id;
    await ok("POST", `/grants/${grant}/expenses`, { allocationId: expense, amount: "40.00" });
    const bankOut = await imported("2026-09-12", "-40.00");
    expect((await preview(spent.transactionId, bankOut)).blockers).toEqual([]);
    await replace(spent.transactionId, bankOut);
    const next = await activeEntry(bankOut);
    expect((await prisma.commitment.findUniqueOrThrow({ where: { id: commitment } })).settledEntryId).toBe(next);
    const funding = await prisma.fundingExpenseAllocation.findMany({ where: { grantId: grant, cancelledAt: null }, include: { allocation: { include: { line: true } } } });
    expect(funding.map((f) => f.allocation.line.entryId)).toEqual([next]);
  });

  it("refuse, sans rien modifier, ce qui ne peut pas être remplacé", async () => {
    // Deux périodes différentes.
    const saisie = await manual("2026-01-03", "-50.00");
    const bank = await imported("2025-12-29", "-50.00");
    expect((await preview(saisie.transactionId, bank)).blockers.join(" ")).toContain("même période");
    const count = await prisma.journalEntry.count();
    await replace(saisie.transactionId, bank, 409);
    expect(await prisma.journalEntry.count()).toBe(count);
    expect(await listed()).toContain(saisie.transactionId);
    // Une ligne de la banque ne se remplace pas ; le sens doit concorder ; la cible vient de la banque.
    await replace(bank, saisie.transactionId, 409);
    await replace(saisie.transactionId, await imported("2026-01-02", "50.00"), 409);
    await replace(saisie.transactionId, (await manual("2026-01-04", "-50.00")).transactionId, 409);
    // La base refuse elle-même de marquer remplacée une saisie encore reliée à une écriture.
    expect(await sqlError(`UPDATE "Transaction" SET "replacedById" = '${bank}', "replacedAt" = now() WHERE id = '${saisie.transactionId}'`)).toContain("encore relié");
  });

  it("exige le droit de comptabiliser", async () => {
    const saisie = await manual("2026-10-27", "-3.00");
    const bank = await imported("2026-10-12", "-3.00");
    expect((await call("POST", `/transactions/${saisie.transactionId}/replace`, reader, { targetId: bank })).statusCode).toBe(403);
    expect((await call("GET", `/transactions/${saisie.transactionId}/replacement-candidates`, reader)).statusCode).toBe(403);
    expect((await call("POST", `/transactions/${saisie.transactionId}/replace`, undefined, { targetId: bank })).statusCode).toBe(401);
  });
});
