import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import { AccountingConflictError, AccountingNotFoundError } from "../accounting/errors.js";
import { parse } from "../accounting/schemas.js";
import { EntriesService } from "../accounting/entries.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { triggerMessage } from "../treasury/db-refusal.js";
import { Money } from "@cotiasso/accounting-domain";
import { type DraftSplit, draftDataFor, draftDataForSplits, rethrowLink } from "../treasury/transaction-links.service.js";

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date attendue au format AAAA-MM-JJ.")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, "Date inexistante.");

const amountString = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, "Montant invalide (chiffres positifs, 2 décimales au plus).")
  .refine((value) => Number(value) > 0, "Le montant doit être supérieur à zéro.");

export const MAX_SPLITS = 10;
/** Répartition d'un montant sur plusieurs catégories (« fractionner ») : au moins deux parts, dont le total égale le montant. */
const splitsInput = z
  .array(z.object({ categoryId: z.uuid("Catégorie invalide."), amount: amountString }).strict())
  .min(2, "Un montant fractionné a au moins deux parts.")
  .max(MAX_SPLITS, `${MAX_SPLITS} parts au plus.`);

/** Une seule catégorie, ou une répartition en parts : jamais les deux, jamais aucune. */
const oneOrSplit = (value: { categoryId?: string | undefined; splits?: unknown }) => (value.categoryId === undefined) !== (value.splits === undefined);
const oneOrSplitMessage = { message: "Choisissez une catégorie, ou répartissez le montant sur plusieurs catégories.", path: ["categoryId"] };

const bookInput = z
  .object({
    categoryId: z.uuid("Catégorie invalide.").optional(),
    splits: splitsInput.optional(),
    projectId: z.uuid().nullish(),
    /** Comptabiliser tout de suite (par défaut). Faux = l'écriture reste un brouillon à relire. */
    post: z.boolean().default(true),
  })
  .strict()
  .refine(oneOrSplit, oneOrSplitMessage);

const correctInput = z
  .object({
    /** Nouvelle catégorie ; absente = on garde la catégorie actuelle. */
    categoryId: z.uuid("Catégorie invalide.").optional(),
    /** Nouveau projet ; `null` = retour au projet par défaut ; absent = on garde le projet actuel. */
    projectId: z.uuid().nullable().optional(),
    label: z.string().trim().min(1, "Description obligatoire.").max(200, "Description trop longue (200 caractères).").optional(),
    post: z.boolean().default(true),
  })
  .strict()
  .refine((value) => value.categoryId !== undefined || value.projectId !== undefined || value.label !== undefined, {
    message: "Indiquez ce qui change : la catégorie, le projet ou la description.",
    path: ["categoryId"],
  });

const adjustInput = z
  .object({
    /** Le montant juste, positif (celui qu'aurait dû porter l'opération). */
    amount: z
      .string()
      .regex(/^\d{1,12}(\.\d{1,2})?$/, "Montant invalide (chiffres positifs, 2 décimales au plus).")
      .refine((value) => Number(value) > 0, "Le montant doit être supérieur à zéro."),
    /** Date de la correction (elle ne remplace pas celle de l'opération d'origine). */
    date: isoDate,
    post: z.boolean().default(true),
  })
  .strict();

const MAX_BULK = 200;
const bulkInput = z
  .object({
    /** Absent : tous les mouvements classés du compte qui ne sont pas encore enregistrés. */
    transactionIds: z.array(z.uuid()).min(1, "Choisissez au moins un mouvement.").max(MAX_BULK, `${MAX_BULK} mouvements au plus à la fois.`).optional(),
    post: z.boolean().default(true),
  })
  .strict();

export interface BulkBookResult {
  booked: number;
  posted: number;
  drafts: number;
  ignored: { transactionId: string; label: string; date: string; reason: string }[];
}

const operationInput = z
  .object({
    financialAccountId: z.uuid("Compte invalide."),
    direction: z.enum(["IN", "OUT"]),
    amount: amountString,
    date: isoDate,
    label: z.string().trim().min(1, "Libellé obligatoire.").max(200, "Libellé trop long (200 caractères)."),
    categoryId: z.uuid("Catégorie invalide.").optional(),
    splits: splitsInput.optional(),
    projectId: z.uuid().nullish(),
    reference: z.string().trim().max(100).nullish(),
    /** Comptabiliser tout de suite (par défaut). Faux = l'écriture reste un brouillon à relire. */
    post: z.boolean().default(true),
  })
  .strict()
  .refine(oneOrSplit, oneOrSplitMessage);

/** Ce que reçoit la contrepartie : une catégorie, ou plusieurs parts. */
type Target = { counterpart: { id: string; number: string; label: string } } | { splits: DraftSplit[] };
const accountNumbers = (target: Target) => ("splits" in target ? target.splits.map((part) => part.accountNumber) : [target.counterpart.number]);

export interface OperationResult {
  transactionId: string;
  entryId: string;
  posted: boolean;
  journalCode: string;
  number: number | null;
}

/**
 * Saisie guidée « J'ai reçu / J'ai dépensé de l'argent » (ADR 0028). Une seule action crée la transaction, l'écriture à
 * partie double (banque + catégorie) et, si demandé et permis, la comptabilise : **tout ou rien**, dans une transaction SQL.
 * Elle ne fait que composer les mécanismes existants (ADR 0014, 0017) ; aucune règle comptable n'est ajoutée ici.
 */
@Injectable()
export class OperationsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EntriesService) private readonly entries: EntriesService,
  ) {}

  /** `outer` : transaction de l'appelant (ex. remboursement d'une demande) — tout est alors défait avec elle. */
  async record(body: unknown, actorId: string, canPost: boolean, outer?: Prisma.TransactionClient): Promise<OperationResult> {
    const input = parse(operationInput, body);
    // Le droit de comptabiliser est distinct : sans lui, on prépare un brouillon au lieu de refuser l'opération.
    const post = input.post && canPost;

    const account = await this.prisma.financialAccount.findUnique({ where: { id: input.financialAccountId }, include: { account: true } });
    if (!account) throw new AccountingNotFoundError("Compte");
    if (account.archivedOn) throw new AccountingConflictError("Ce compte est archivé : on n'y enregistre plus d'opération.");
    let target: Target;
    if (input.splits) {
      target = { splits: await this.resolveSplits(input.splits, input.direction, input.amount) };
    } else {
      const category = await this.prisma.operationCategory.findUnique({ where: { id: input.categoryId! }, include: { account: true } });
      if (!category || !category.active) throw new AccountingNotFoundError("Catégorie");
      if (category.direction !== input.direction) {
        throw new AccountingConflictError("Cette catégorie ne correspond pas au sens de l'opération (argent reçu ou dépensé).");
      }
      target = { counterpart: category.account };
    }
    const date = new Date(`${input.date}T00:00:00Z`);
    const year = await this.prisma.fiscalYear.findFirst({ where: { start: { lte: date }, end: { gte: date } }, select: { id: true, status: true } });
    if (!year) {
      throw new AccountingConflictError("Aucun exercice ne couvre cette date. Vérifiez la date, ou créez l'exercice dans Paramètres › Comptabilité.");
    }
    if (year.status !== "OPEN") throw new AccountingConflictError("L'exercice de cette date est fermé à la saisie : on n'y enregistre plus d'opération.");

    // Une dépense ou une recette appartient à un projet ; sans choix, c'est le projet permanent « Fonctionnement ».
    let projectId = input.projectId ?? null;
    if (!projectId && accountNumbers(target).some((number) => /^[67]/.test(number))) {
      projectId = (await this.prisma.project.findFirst({ where: { permanent: true }, select: { id: true } }))?.id ?? null;
    }

    const signed = input.direction === "IN" ? input.amount : `-${input.amount}`;
    let journalCode = "";
    let number: number | null = null;
    const created = await this.inTx(outer, async (db) => {
        const transaction = await db.transaction.create({
          data: {
            financialAccountId: account.id,
            operationDate: date,
            amount: signed,
            label: input.label,
            reference: input.reference ?? null,
            projectId,
            // Un mouvement fractionné n'a pas de catégorie unique : ses parts sont dans les lignes de l'écriture.
            counterpartAccountId: "splits" in target ? null : target.counterpart.id,
            createdBy: actorId,
          },
        });
        const entry = await db.journalEntry.create({
          data: this.draftFor(
            {
              id: transaction.id,
              label: transaction.label,
              reference: transaction.reference,
              amount: transaction.amount,
              operationDate: transaction.operationDate,
              projectId,
              financialAccount: { accountId: account.accountId, journalId: account.journalId },
            },
            target,
            year.id,
            actorId,
          ),
          select: { id: true },
        });
        await db.treasuryMatch.create({ data: { transactionId: transaction.id, entryId: entry.id, financialAccountId: account.id, createdBy: actorId } });
        if (post) {
          const posted = await db.journalEntry.update({
            where: { id: entry.id },
            data: { status: "POSTED", postedBy: actorId },
            select: { number: true, journal: { select: { code: true } } },
          });
          number = posted.number;
          journalCode = posted.journal.code;
        }
        return { transactionId: transaction.id, entryId: entry.id };
      })
      .catch((error) => {
        const refusal = triggerMessage(error);
        if (refusal && !/P2002|Unique constraint/.test(String((error as Error)?.message))) throw new AccountingConflictError(refusal);
        return rethrowLink(error);
      });

    if (!journalCode) {
      journalCode = (await this.prisma.journal.findUniqueOrThrow({ where: { id: account.journalId }, select: { code: true } })).code;
    }
    await this.audit.record({
      action: "operation.recorded",
      objectType: "Transaction",
      objectId: created.transactionId,
      actorId,
      details: { direction: input.direction, entryId: created.entryId, posted: post, ...("splits" in target && { parts: target.splits.length }) },
    }, outer);
    return { ...created, posted: post, journalCode, number };
  }

  /**
   * « Corriger » une opération déjà enregistrée dans les comptes : l'écriture est **contrepassée puis refaite** avec la nouvelle
   * catégorie, le nouveau projet ou la nouvelle description, dans **une seule transaction SQL** (tout ou rien). Rien n'est effacé :
   * l'historique garde l'écriture d'origine, son inverse et la nouvelle. Le montant et la date ne se corrigent pas ici : ils sont
   * figés dès que le mouvement a été relié à une écriture (garantie en base, ADR 0017).
   */
  async correct(transactionId: string, body: unknown, actorId: string, canPost: boolean): Promise<OperationResult & { reversedEntryId: string }> {
    const input = parse(correctInput, body);
    const post = input.post && canPost;
    const tx = await this.prisma.transaction.findUnique({
      where: { id: transactionId },
      include: {
        financialAccount: true,
        counterpartAccount: true,
        reconciliation: { select: { status: true } },
        matches: { where: { status: "ACTIVE" }, include: { entry: { select: { id: true, status: true, _count: { select: { lines: true } } } } } },
        transferOut: true,
        transferIn: true,
      },
    });
    if (!tx || tx.replacedById !== null) throw new AccountingNotFoundError("Mouvement");
    const active = tx.matches[0];
    if (!active) throw new AccountingConflictError("Ce mouvement n'est pas encore enregistré dans les comptes : classez-le et enregistrez-le directement, il n'y a rien à corriger.");
    if (active.entry.status !== "POSTED") {
      throw new AccountingConflictError("Cette opération est encore en brouillon : modifiez le brouillon directement (« Relire le brouillon »), inutile de la corriger.");
    }
    if (tx.transferOut || tx.transferIn) throw new AccountingConflictError("Ce mouvement fait partie d'un virement entre vos comptes : annulez le virement plutôt que de le corriger.");
    if (tx.reconciliation?.status === "VALIDATED") {
      throw new AccountingConflictError("Ce mouvement a déjà été vérifié avec le relevé de la banque : on ne le corrige plus. Annulez d'abord cette vérification si vous devez le changer.");
    }
    if (active.entry._count.lines !== 2) {
      throw new AccountingConflictError("Cette opération a été saisie avec plusieurs lignes : corrigez-la depuis la Comptabilité (contrepassez l'écriture, puis saisissez la bonne).");
    }

    let counterpart = tx.counterpartAccount;
    if (input.categoryId !== undefined) {
      const category = await this.prisma.operationCategory.findUnique({ where: { id: input.categoryId }, include: { account: true } });
      if (!category || !category.active) throw new AccountingNotFoundError("Catégorie");
      if (category.direction !== (tx.amount.gt(0) ? "IN" : "OUT")) {
        throw new AccountingConflictError(
          tx.amount.gt(0) ? "Ce mouvement est de l'argent reçu : choisissez une catégorie d'argent reçu." : "Ce mouvement est de l'argent dépensé : choisissez une catégorie d'argent dépensé.",
        );
      }
      counterpart = category.account;
    }
    if (!counterpart) throw new AccountingConflictError("Ce mouvement n'a pas de catégorie : choisissez-en une.");
    const projectId = input.projectId === undefined ? tx.projectId : input.projectId;
    const label = input.label ?? tx.label;
    if (counterpart.id === tx.counterpartAccountId && projectId === tx.projectId && label === tx.label) {
      throw new AccountingConflictError("Rien n'a changé : choisissez une autre catégorie, un autre projet ou une autre description.");
    }
    const result = await this.bookRow({ ...tx, label }, { counterpart }, projectId, post, actorId, true, { reverseEntryId: active.entry.id, label: input.label });
    return { ...result, reversedEntryId: active.entry.id };
  }

  /**
   * « Corriger le montant » (ADR 0032) : le montant d'un mouvement relié à une écriture est figé en base (ADR 0017). Plutôt que de
   * relâcher cette garantie, on **ajoute un mouvement de régularisation** de l'écart, dans la même catégorie et le même projet,
   * enregistré aussitôt dans les comptes. L'original n'est pas touché ; le solde redevient juste ; l'historique reste lisible.
   */
  async adjustAmount(transactionId: string, body: unknown, actorId: string, canPost: boolean): Promise<OperationResult & { adjustedTransactionId: string; difference: string }> {
    const input = parse(adjustInput, body);
    const post = input.post && canPost;
    const tx = await this.prisma.transaction.findUnique({
      where: { id: transactionId },
      include: {
        financialAccount: true,
        counterpartAccount: true,
        matches: { where: { status: "ACTIVE" }, include: { entry: { select: { status: true } } } },
        transferOut: true,
        transferIn: true,
      },
    });
    if (!tx || tx.replacedById !== null) throw new AccountingNotFoundError("Mouvement");
    const active = tx.matches[0];
    if (!active) throw new AccountingConflictError("Ce mouvement n'est pas encore enregistré dans les comptes : classez-le et enregistrez-le directement avec le bon montant.");
    if (active.entry.status !== "POSTED") {
      throw new AccountingConflictError("Cette opération est encore en brouillon : modifiez le brouillon directement (« Relire le brouillon »).");
    }
    if (tx.transferOut || tx.transferIn) throw new AccountingConflictError("Ce mouvement fait partie d'un virement entre vos comptes : annulez le virement plutôt que de corriger son montant.");
    if (!tx.counterpartAccount) throw new AccountingConflictError("Ce mouvement n'a pas de catégorie unique (il est réparti sur plusieurs catégories) : corrigez-le depuis la Comptabilité, en contrepassant l'écriture puis en saisissant la bonne.");
    if (tx.financialAccount.archivedOn) throw new AccountingConflictError("Ce compte est archivé : on n'y enregistre plus de correction.");
    const incoming = tx.amount.gt(0);
    const gap = tx.amount.abs().minus(input.amount); // > 0 : le montant enregistré est trop élevé
    if (gap.isZero()) throw new AccountingConflictError("Le montant indiqué est déjà celui de l'opération : rien à corriger.");
    const delta = incoming ? gap.negated() : gap; // écart signé à ajouter au compte
    const date = new Date(`${input.date}T00:00:00Z`);
    const year = await this.prisma.fiscalYear.findFirst({ where: { start: { lte: date }, end: { gte: date } }, select: { status: true } });
    if (!year) throw new AccountingConflictError("Aucun exercice ne couvre la date de la correction. Vérifiez la date, ou créez l'exercice dans Paramètres › Comptabilité.");
    if (year.status !== "OPEN") throw new AccountingConflictError("L'exercice de cette date est fermé à la saisie : choisissez une date dans un exercice ouvert.");

    const label = `Correction : ${tx.label}`.slice(0, 200);
    const created = await this.prisma.transaction.create({
      data: {
        financialAccountId: tx.financialAccountId,
        operationDate: date,
        amount: delta.toFixed(2),
        label,
        reference: null,
        projectId: tx.projectId,
        counterpartAccountId: tx.counterpartAccountId,
        createdBy: actorId,
      },
    });
    try {
      const result = await this.bookRow(
        { ...created, financialAccount: { accountId: tx.financialAccount.accountId, journalId: tx.financialAccount.journalId } },
        { counterpart: tx.counterpartAccount },
        tx.projectId,
        post,
        actorId,
        false,
      );
      await this.audit.record({
        action: "operation.amount-adjusted",
        objectType: "Transaction",
        objectId: tx.id,
        actorId,
        details: { adjustmentTransactionId: created.id, entryId: result.entryId, posted: post },
      });
      return { ...result, adjustedTransactionId: tx.id, difference: delta.toFixed(2) };
    } catch (error) {
      // Le mouvement de correction vient d'être créé et n'est relié à rien : on le retire pour ne rien laisser derrière.
      await this.prisma.transaction.delete({ where: { id: created.id } }).catch(() => undefined);
      throw error;
    }
  }

  /**
   * « Classer et enregistrer » un mouvement qui existe déjà (importé du relevé ou saisi) : applique la catégorie (et le
   * projet), prépare l'écriture, la relie et, si permis, la comptabilise — tout ou rien. Les mouvements déjà liés à une
   * écriture, ou membres d'un virement, sont refusés avec leur raison.
   */
  async book(transactionId: string, body: unknown, actorId: string, canPost: boolean, outer?: Prisma.TransactionClient): Promise<OperationResult> {
    const input = parse(bookInput, body);
    const post = input.post && canPost;
    const tx = await this.prisma.transaction.findUnique({
      where: { id: transactionId },
      include: { financialAccount: true, matches: { where: { status: "ACTIVE" } }, transferOut: true, transferIn: true },
    });
    if (!tx || tx.replacedById !== null) throw new AccountingNotFoundError("Mouvement");
    if (tx.matches.length > 0) throw new AccountingConflictError("Ce mouvement est déjà enregistré dans les comptes (ou en brouillon).");
    if (tx.transferOut || tx.transferIn) throw new AccountingConflictError("Ce mouvement fait partie d'un virement entre vos comptes : il s'enregistre avec le virement.");
    if (tx.financialAccount.archivedOn) throw new AccountingConflictError("Ce compte est archivé.");
    const incoming = tx.amount.gt(0);
    if (input.splits) {
      const splits = await this.resolveSplits(input.splits, incoming ? "IN" : "OUT", tx.amount.abs().toFixed(2));
      return this.bookRow(tx, { splits }, input.projectId ?? tx.projectId ?? null, post, actorId, true, undefined, outer);
    }
    const category = await this.prisma.operationCategory.findUnique({ where: { id: input.categoryId! }, include: { account: true } });
    if (!category || !category.active) throw new AccountingNotFoundError("Catégorie");
    if (category.direction !== (incoming ? "IN" : "OUT")) {
      throw new AccountingConflictError(
        incoming ? "Ce mouvement est de l'argent reçu : choisissez une catégorie d'argent reçu." : "Ce mouvement est de l'argent dépensé : choisissez une catégorie d'argent dépensé.",
      );
    }
    return this.bookRow(tx, { counterpart: category.account }, input.projectId ?? tx.projectId ?? null, post, actorId, true, undefined, outer);
  }

  /**
   * Valide une répartition : catégories existantes, actives, du bon sens et distinctes, montants en centimes dont le total
   * égale **exactement** le montant à répartir. Rend les parts prêtes à devenir des lignes d'écriture.
   */
  private async resolveSplits(parts: { categoryId: string; amount: string }[], direction: "IN" | "OUT", total: string): Promise<DraftSplit[]> {
    const ids = parts.map((part) => part.categoryId);
    if (new Set(ids).size !== ids.length) {
      throw new AccountingConflictError("Une catégorie ne peut apparaître qu'une fois : regroupez ses montants sur une seule ligne.");
    }
    const categories = await this.prisma.operationCategory.findMany({ where: { id: { in: ids } }, include: { account: true } });
    const byId = new Map(categories.map((category) => [category.id, category]));
    let sum = Money.zero();
    const resolved: DraftSplit[] = [];
    for (const part of parts) {
      const category = byId.get(part.categoryId);
      if (!category || !category.active) throw new AccountingNotFoundError("Catégorie");
      if (category.direction !== direction) {
        throw new AccountingConflictError(
          direction === "IN"
            ? `« ${category.label} » est une catégorie d'argent dépensé : choisissez des catégories d'argent reçu.`
            : `« ${category.label} » est une catégorie d'argent reçu : choisissez des catégories d'argent dépensé.`,
        );
      }
      const amount = Money.parse(part.amount);
      sum = sum.add(amount);
      resolved.push({ accountId: category.accountId, accountNumber: category.account.number, amount: amount.toString() });
    }
    const expected = Money.parse(total);
    if (!sum.equals(expected)) {
      throw new AccountingConflictError(
        `Le total des parts (${sum.toString()} €) doit être égal au montant du mouvement (${expected.toString()} €) : il reste ${expected.subtract(sum).toString()} € à répartir.`,
      );
    }
    return resolved;
  }

  private inTx<T>(outer: Prisma.TransactionClient | undefined, work: (db: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return outer ? work(outer) : this.prisma.$transaction(work);
  }

  private draftFor(
    tx: { id: string; label: string; reference: string | null; amount: Prisma.Decimal; operationDate: Date; projectId: string | null; financialAccount: { accountId: string; journalId: string } },
    target: Target,
    fiscalYearId: string,
    actorId: string,
  ): Prisma.JournalEntryUncheckedCreateInput {
    return "splits" in target
      ? draftDataForSplits(tx, target.splits, fiscalYearId, actorId)
      : draftDataFor({ ...tx, counterpartAccountId: target.counterpart.id, counterpartAccount: target.counterpart }, fiscalYearId, actorId);
  }

  /**
   * Enregistre dans les comptes les mouvements **déjà classés** d'un compte (tous, ou une sélection), dans l'ordre
   * chronologique. Chaque mouvement est traité **à part** : un refus n'empêche pas les autres, et le compte rendu dit
   * pourquoi chaque mouvement ignoré l'a été. Relancer ne crée aucun doublon (les mouvements déjà enregistrés sont ignorés).
   */
  async bookMany(accountId: string, body: unknown, actorId: string, canPost: boolean): Promise<BulkBookResult> {
    const input = parse(bulkInput, body);
    const post = input.post && canPost;
    const account = await this.prisma.financialAccount.findUnique({ where: { id: accountId }, select: { id: true, archivedOn: true } });
    if (!account) throw new AccountingNotFoundError("Compte");
    if (account.archivedOn) throw new AccountingConflictError("Ce compte est archivé : on n'y enregistre plus d'opération.");

    const rows = await this.prisma.transaction.findMany({
      where: {
        financialAccountId: accountId,
        replacedById: null,
        ...(input.transactionIds ? { id: { in: input.transactionIds } } : { counterpartAccountId: { not: null }, matches: { none: { status: "ACTIVE" } }, transferOut: null, transferIn: null }),
      },
      include: { financialAccount: true, counterpartAccount: true, matches: { where: { status: "ACTIVE" } }, transferOut: true, transferIn: true },
      orderBy: [{ operationDate: "asc" }, { id: "asc" }],
      take: MAX_BULK + 1,
    });
    if (rows.length > MAX_BULK) {
      throw new AccountingConflictError(`Il y a plus de ${MAX_BULK} mouvements à enregistrer d'un coup : sélectionnez-en moins (par période, par exemple), puis recommencez.`);
    }

    const ignored: BulkBookResult["ignored"] = [];
    let booked = 0;
    let posted = 0;
    for (const tx of rows) {
      const refuse = (reason: string) => ignored.push({ transactionId: tx.id, label: tx.label, date: tx.operationDate.toISOString().slice(0, 10), reason });
      if (tx.matches.length > 0) {
        refuse("Déjà enregistré dans les comptes (ou en brouillon).");
        continue;
      }
      if (tx.transferOut || tx.transferIn) {
        refuse("Fait partie d'un virement entre vos comptes : il s'enregistre avec le virement.");
        continue;
      }
      if (!tx.counterpartAccount) {
        refuse("Pas encore classé : choisissez d'abord sa catégorie.");
        continue;
      }
      try {
        const result = await this.bookRow(tx, { counterpart: tx.counterpartAccount }, tx.projectId, post, actorId, false);
        booked++;
        if (result.posted) posted++;
      } catch (error) {
        if (error instanceof AccountingConflictError || error instanceof AccountingNotFoundError) refuse(error.message);
        else refuse("Refusé par les contrôles de la comptabilité. Ouvrez ce mouvement pour voir pourquoi.");
      }
    }
    await this.audit.record({ action: "operations.booked-many", objectType: "FinancialAccount", objectId: accountId, actorId, details: { booked, posted, ignored: ignored.length } });
    return { booked, posted, drafts: booked - posted, ignored };
  }

  /** Cœur commun de « classer et enregistrer » : exercice, projet par défaut, écriture, liaison, comptabilisation — tout ou rien pour ce mouvement. */
  private async bookRow(
    tx: {
      id: string;
      label: string;
      reference: string | null;
      amount: Prisma.Decimal;
      operationDate: Date;
      projectId: string | null;
      financialAccountId: string;
      financialAccount: { accountId: string; journalId: string };
    },
    target: Target,
    wantedProjectId: string | null,
    post: boolean,
    actorId: string,
    auditEach = true,
    /** Correction : l'écriture d'origine est contrepassée dans la même transaction SQL, avant la nouvelle. */
    correction?: { reverseEntryId: string; label: string | undefined },
    outer?: Prisma.TransactionClient,
  ): Promise<OperationResult> {
    const projectIdWanted = wantedProjectId;
    const year = await this.prisma.fiscalYear.findFirst({ where: { start: { lte: tx.operationDate }, end: { gte: tx.operationDate } }, select: { id: true, status: true } });
    if (!year) throw new AccountingConflictError("Aucun exercice ne couvre la date de ce mouvement. Créez l'exercice dans Paramètres › Comptabilité.");
    if (year.status !== "OPEN") throw new AccountingConflictError("L'exercice de ce mouvement est fermé à la saisie.");
    let projectId = projectIdWanted;
    if (!projectId && accountNumbers(target).some((number) => /^[67]/.test(number))) {
      projectId = (await this.prisma.project.findFirst({ where: { permanent: true }, select: { id: true } }))?.id ?? null;
    }

    let number: number | null = null;
    let journalCode = "";
    const entryId = await this.inTx(outer, async (db) => {
        if (correction) {
          await this.entries.reverseWithin(db, correction.reverseEntryId, actorId);
          if (correction.label !== undefined) await db.transaction.update({ where: { id: tx.id }, data: { label: correction.label } });
        }
        // Un mouvement fractionné n'a pas de catégorie unique : on efface l'éventuelle ancienne, les parts sont dans l'écriture.
        await db.transaction.update({ where: { id: tx.id }, data: { counterpartAccountId: "splits" in target ? null : target.counterpart.id, projectId } });
        const entry = await db.journalEntry.create({
          data: this.draftFor(
            {
              id: tx.id,
              label: tx.label,
              reference: tx.reference,
              amount: tx.amount,
              operationDate: tx.operationDate,
              projectId,
              financialAccount: { accountId: tx.financialAccount.accountId, journalId: tx.financialAccount.journalId },
            },
            target,
            year.id,
            actorId,
          ),
          select: { id: true },
        });
        await db.treasuryMatch.create({ data: { transactionId: tx.id, entryId: entry.id, financialAccountId: tx.financialAccountId, createdBy: actorId } });
        if (post) {
          const posted = await db.journalEntry.update({
            where: { id: entry.id },
            data: { status: "POSTED", postedBy: actorId },
            select: { number: true, journal: { select: { code: true } } },
          });
          number = posted.number;
          journalCode = posted.journal.code;
        }
        return entry.id;
      })
      .catch((error) => {
        const refusal = triggerMessage(error);
        if (refusal && !/P2002|Unique constraint/.test(String((error as Error)?.message))) throw new AccountingConflictError(refusal);
        return rethrowLink(error);
      });
    if (!journalCode) journalCode = (await this.prisma.journal.findUniqueOrThrow({ where: { id: tx.financialAccount.journalId }, select: { code: true } })).code;
    if (correction) {
      await this.audit.record({ action: "operation.corrected", objectType: "Transaction", objectId: tx.id, actorId, details: { entryId, reversedEntryId: correction.reverseEntryId, posted: post } });
    } else if (auditEach) {
      await this.audit.record({ action: "operation.booked", objectType: "Transaction", objectId: tx.id, actorId, details: { entryId, posted: post, ...("splits" in target && { parts: target.splits.length }) } }, outer);
    }
    return { transactionId: tx.id, entryId, posted: post, journalCode, number };
  }
}
