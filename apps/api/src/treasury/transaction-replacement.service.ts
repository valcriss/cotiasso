import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import { Money } from "@cotiasso/accounting-domain";
import { EntriesService } from "../accounting/entries.service.js";
import { AccountingConflictError, AccountingNotFoundError } from "../accounting/errors.js";
import { parse } from "../accounting/schemas.js";
import { AuditService } from "../audit/audit.service.js";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { triggerMessage } from "./db-refusal.js";
import { transactionInclude, transactionView, type TransactionView } from "./transactions.service.js";

const replaceInput = z.object({ targetId: z.uuid("Ligne de la banque invalide.") }).strict();
const previewQuery = z.object({ targetId: z.uuid("Ligne de la banque invalide.") }).strict();

const MAX_CANDIDATES = 50;
const CANCEL_REASON = "Reporté sur la ligne de la banque qui remplace la saisie manuelle";

export interface ReplacementSide {
  id: string;
  operationDate: string;
  amount: string;
  label: string;
}

export interface ReplacementCandidate extends ReplacementSide {
  sameAmount: boolean;
  /** Déjà dans les comptes (écriture comptabilisée), en brouillon, ou pas encore. */
  accounting: "NONE" | "IN_PROGRESS" | "POSTED";
}

/**
 * Ce que devient la comptabilité :
 * UNCHANGED — la saisie n'a pas d'écriture ; RELINK — l'écriture a déjà la bonne date et le bon montant, elle est
 * rattachée telle quelle ; REDATE_DRAFT — son brouillon prend la date et le montant de la banque ; REPOST — écriture
 * inverse puis nouvelle écriture à la date de la banque ; REVERSE_DUPLICATE et DELETE_DUPLICATE_DRAFT — la ligne de la
 * banque a déjà sa propre écriture, celle de la saisie fait double emploi.
 */
export type ReplacementAccounting = "UNCHANGED" | "RELINK" | "REDATE_DRAFT" | "REPOST" | "REVERSE_DUPLICATE" | "DELETE_DUPLICATE_DRAFT";

export interface ReplacementPreview {
  source: ReplacementSide;
  target: ReplacementSide;
  accounting: ReplacementAccounting;
  /** Ce qui empêche le remplacement ; vide = possible. */
  blockers: string[];
  /** Ce qui se passera, en phrases courantes. */
  consequences: string[];
}

export interface ReplacementResult {
  transaction: TransactionView;
  accounting: ReplacementAccounting;
}

const movementInclude = {
  reconciliation: { select: { id: true, status: true } },
  transferOut: { select: { id: true } },
  transferIn: { select: { id: true } },
  reimbursementPayment: { select: { id: true, requestId: true } },
  project: { select: { status: true } },
  paymentAllocations: {
    where: { cancelledAt: null },
    include: { membership: { select: { id: true, status: true } } },
  },
  grantPayments: { where: { cancelledAt: null }, include: { grant: { select: { status: true } } } },
  matches: {
    where: { status: "ACTIVE" },
    include: {
      entry: {
        include: {
          fiscalYear: { select: { id: true, status: true } },
          lines: { orderBy: { position: "asc" }, include: { allocations: { include: { fundings: { where: { cancelledAt: null }, include: { grant: { select: { status: true } } } } } } } },
          matches: { where: { status: "ACTIVE" }, select: { transactionId: true } },
          settledCommitments: { where: { status: "SETTLED" }, select: { id: true } },
        },
      },
    },
  },
} satisfies Prisma.TransactionInclude;

type Movement = Prisma.TransactionGetPayload<{ include: typeof movementInclude }>;
type LinkedEntry = Movement["matches"][number]["entry"];

interface Plan extends ReplacementPreview {
  from: Movement;
  to: Movement;
  /** Brouillon de la ligne de la banque, abandonné au profit de l'écriture comptabilisée de la saisie. */
  discardTargetDraft: boolean;
}

const day = (date: Date) => date.toISOString().slice(0, 10);
const french = (date: Date) => day(date).split("-").reverse().join("/");
const euros = (value: Prisma.Decimal) => `${value.toFixed(2).replace(".", ",")} €`;
const side = (t: Movement): ReplacementSide => ({ id: t.id, operationDate: day(t.operationDate), amount: Money.parse(t.amount.toFixed(2)).toString(), label: t.label });
const entryOf = (t: Movement): LinkedEntry | null => t.matches[0]?.entry ?? null;
const rank = (entry: LinkedEntry | null) => (!entry ? 0 : entry.status === "DRAFT" ? 1 : 2);
const fundingOf = (entry: LinkedEntry | null) => entry?.lines.flatMap((line) => line.allocations.flatMap((a) => a.fundings)) ?? [];

/**
 * « C'est le même mouvement qu'une ligne de la banque » (ADR 0037) : une saisie manuelle en double est remplacée par la
 * ligne de la banque, dont la date, le montant et l'identifiant restent. La saisie sort des listes et des calculs sans être
 * effacée ; une écriture comptabilisée n'est jamais réécrite (elle est contrepassée). Tout ou rien, dans une transaction
 * SQL ; les cas interdits sont aussi refusés par la base.
 */
@Injectable()
export class TransactionReplacementService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EntriesService) private readonly entries: EntriesService,
  ) {}

  /** Lignes de la banque qui peuvent remplacer la saisie : même compte et même sens, sans limite de dates ; les plus proches d'abord. */
  async candidates(sourceId: string): Promise<ReplacementCandidate[]> {
    const source = await this.movement(this.prisma, sourceId);
    this.assertReplaceable(source);
    const rows = await this.prisma.transaction.findMany({
      where: {
        id: { not: source.id },
        financialAccountId: source.financialAccountId,
        externalId: { not: null },
        replacedById: null,
        transferOut: null,
        transferIn: null,
        amount: source.amount.gt(0) ? { gt: 0 } : { lt: 0 },
      },
      include: { matches: { where: { status: "ACTIVE" }, include: { entry: { select: { status: true } } } } },
    });
    const distance = (date: Date) => Math.abs(date.getTime() - source.operationDate.getTime());
    return rows
      .sort((a, b) => Number(b.amount.equals(source.amount)) - Number(a.amount.equals(source.amount)) || distance(a.operationDate) - distance(b.operationDate) || a.id.localeCompare(b.id))
      .slice(0, MAX_CANDIDATES)
      .map((t) => ({
        id: t.id,
        operationDate: day(t.operationDate),
        amount: Money.parse(t.amount.toFixed(2)).toString(),
        label: t.label,
        sameAmount: t.amount.equals(source.amount),
        accounting: !t.matches[0] ? "NONE" : t.matches[0].entry.status === "DRAFT" ? "IN_PROGRESS" : "POSTED",
      }));
  }

  /** Dit, sans rien écrire, ce que ferait le remplacement (même calcul que l'exécution). */
  async preview(sourceId: string, query: unknown): Promise<ReplacementPreview> {
    const { targetId } = parse(previewQuery, query);
    const { source, target, accounting, blockers, consequences } = await this.plan(this.prisma, sourceId, targetId);
    return { source, target, accounting, blockers, consequences };
  }

  async replace(sourceId: string, body: unknown, actorId: string): Promise<ReplacementResult> {
    const { targetId } = parse(replaceInput, body);
    const done = await this.prisma
      .$transaction(
        async (db) => {
          // Verrous dans un ordre stable : deux remplacements croisés ne s'interbloquent pas.
          for (const id of [sourceId, targetId].sort()) await db.$queryRaw`SELECT id FROM "Transaction" WHERE id = ${id}::uuid FOR UPDATE`;
          const plan = await this.plan(db, sourceId, targetId);
          if (plan.blockers.length > 0) throw new AccountingConflictError(plan.blockers.join(" "));
          return { plan, ...(await this.apply(db, plan, actorId)) };
        },
        { timeout: 20_000 },
      )
      .catch((error: unknown) => {
        if (error instanceof AccountingConflictError || error instanceof AccountingNotFoundError) throw error;
        const refusal = triggerMessage(error);
        if (refusal && !/P2002|Unique constraint/.test(String((error as Error)?.message))) {
          throw new AccountingConflictError(`Le remplacement a été refusé et rien n'a été modifié : ${refusal}`);
        }
        throw error;
      });

    await this.audit.record({
      action: "transaction.replaced",
      objectType: "Transaction",
      objectId: sourceId,
      actorId,
      details: {
        replacedBy: targetId,
        accounting: done.plan.accounting,
        ...(done.reversedEntryId && { reversedEntryId: done.reversedEntryId }),
        ...(done.entryId && { entryId: done.entryId }),
      },
    });
    const row = await this.prisma.transaction.findUniqueOrThrow({ where: { id: targetId }, include: transactionInclude });
    return { transaction: transactionView(row), accounting: done.plan.accounting };
  }

  private async movement(db: Prisma.TransactionClient, id: string): Promise<Movement> {
    const row = await db.transaction.findUnique({ where: { id }, include: movementInclude });
    if (!row || row.replacedById !== null) throw new AccountingNotFoundError("Mouvement");
    return row;
  }

  private assertReplaceable(source: Movement): void {
    if (source.origin !== "MANUAL" || source.externalId !== null) {
      throw new AccountingConflictError("Ce mouvement vient déjà de la banque : seule une saisie faite à la main peut être remplacée par une ligne de la banque.");
    }
  }

  private async plan(db: Prisma.TransactionClient, sourceId: string, targetId: string): Promise<Plan> {
    const from = await this.movement(db, sourceId);
    const to = await this.movement(db, targetId);
    this.assertReplaceable(from);
    if (from.id === to.id || from.financialAccountId !== to.financialAccountId || to.externalId === null) {
      throw new AccountingConflictError("Choisissez une ligne venue de la banque, sur le même compte.");
    }
    if (from.amount.gt(0) !== to.amount.gt(0)) {
      throw new AccountingConflictError("Les deux mouvements doivent aller dans le même sens (argent reçu ou argent dépensé).");
    }

    const blockers: string[] = [];
    const sourceEntry = entryOf(from);
    const targetEntry = entryOf(to);
    const sameAmount = from.amount.equals(to.amount);

    if (from.transferOut || from.transferIn || to.transferOut || to.transferIn) {
      blockers.push("L'un des deux mouvements fait partie d'un virement entre vos comptes : annulez d'abord le virement.");
    }
    if (from.reconciliation?.status === "VALIDATED") {
      blockers.push("La saisie a déjà été vérifiée avec le relevé de la banque : annulez d'abord cette vérification.");
    }
    if (sourceEntry && sourceEntry.matches.some((m) => m.transactionId !== from.id)) {
      blockers.push("L'écriture de la saisie couvre aussi un autre mouvement : annulez d'abord l'opération.");
    }

    let accounting: ReplacementAccounting = "UNCHANGED";
    let discardTargetDraft = false;
    if (sourceEntry) {
      if (targetEntry && rank(targetEntry) >= rank(sourceEntry)) {
        accounting = sourceEntry.status === "DRAFT" ? "DELETE_DUPLICATE_DRAFT" : "REVERSE_DUPLICATE";
      } else {
        discardTargetDraft = targetEntry !== null;
        const sameDate = day(sourceEntry.date) === day(to.operationDate);
        accounting = sameDate && sameAmount ? "RELINK" : sourceEntry.status === "DRAFT" ? "REDATE_DRAFT" : "REPOST";
        if (!sameAmount && (sourceEntry.lines.length !== 2 ||sourceEntry.lines.some((line) => line.allocations.length > 1))) {
          blockers.push(
            "Le montant de la banque est différent et la saisie est répartie sur plusieurs lignes : annulez d'abord l'opération (« Annuler l'opération »), puis recommencez et classez la ligne de la banque avec la nouvelle répartition.",
          );
        }
        if (accounting !== "RELINK") {
          const year = await db.fiscalYear.findFirst({ where: { start: { lte: to.operationDate }, end: { gte: to.operationDate } }, select: { id: true } });
          if (year?.id !== sourceEntry.fiscalYearId) {
            blockers.push("La date de la saisie et celle de la banque ne sont pas dans la même période comptable : cette correction n'est pas prise en charge ici. Demandez à la personne qui tient la comptabilité.");
          }
        }
      }
      if ((accounting === "REPOST" || accounting === "REVERSE_DUPLICATE" || accounting === "REDATE_DRAFT") && sourceEntry.fiscalYear.status !== "OPEN") {
        blockers.push("La période comptable de la saisie est fermée ou clôturée : son écriture ne peut plus être corrigée.");
      }
    }

    const funding = fundingOf(sourceEntry);
    if (funding.length > 0 && (accounting === "REVERSE_DUPLICATE" || (accounting === "REPOST" && !sameAmount))) {
      blockers.push("Cette dépense est affectée à une subvention : annulez d'abord cette affectation (Subventions), puis recommencez.");
    } else if (accounting === "REPOST" && funding.some((f) => f.grant.status !== "GRANTED")) {
      blockers.push("Cette dépense est affectée à une subvention déjà clôturée : son écriture ne peut plus être remplacée.");
    }

    const allocations = [...from.paymentAllocations, ...from.grantPayments];
    if (allocations.length > 0) {
      const total = [...allocations, ...to.paymentAllocations, ...to.grantPayments].reduce((sum, a) => sum.plus(a.amount), from.amount.minus(from.amount));
      if (total.gt(to.amount.abs())) {
        blockers.push(
          `Les rattachements (cotisations ou subventions) dépasseraient le montant de la ligne de la banque (${euros(total)} pour ${euros(to.amount.abs())}) : annulez d'abord ceux qui sont en trop ou en double.`,
        );
      }
      if (from.grantPayments.some((p) => p.grant.status !== "GRANTED")) {
        blockers.push("La saisie est rattachée à une subvention déjà clôturée : ses versements ne changent plus.");
      }
      if (from.paymentAllocations.some((p) => p.membership.status === "CANCELLED")) {
        blockers.push("La saisie est rattachée à une inscription annulée : annulez d'abord ce rattachement.");
      }
    }

    if (from.reimbursementPayment) {
      if (!sameAmount) blockers.push("La saisie est le paiement d'une demande de remboursement : la ligne de la banque doit avoir exactement le même montant.");
      if (to.reimbursementPayment) blockers.push("La ligne de la banque paie déjà une autre demande de remboursement.");
    }

    const consequences = await this.describe(db, { from, to, accounting, discardTargetDraft });
    return { source: side(from), target: side(to), accounting, blockers, consequences, from, to, discardTargetDraft };
  }

  private async describe(
    db: Prisma.TransactionClient,
    { from, to, accounting, discardTargetDraft }: Pick<Plan, "from" | "to" | "accounting" | "discardTargetDraft">,
  ): Promise<string[]> {
    const lines = [
      `La saisie « ${from.label} » du ${french(from.operationDate)} (${euros(from.amount)}) disparaît des mouvements du compte et ne compte plus dans le solde.`,
      `La ligne de la banque « ${to.label} » du ${french(to.operationDate)} (${euros(to.amount)}) reste, avec sa date et son montant.`,
    ];
    const entry = entryOf(from);
    if (accounting === "UNCHANGED") lines.push("Dans les comptes : rien ne change, la saisie n'y était pas enregistrée.");
    if (accounting === "RELINK") lines.push("Dans les comptes : l'écriture de la saisie est déjà à la bonne date et au bon montant, elle est rattachée telle quelle à la ligne de la banque.");
    if (accounting === "REDATE_DRAFT") lines.push(`Dans les comptes : le brouillon de la saisie prend la date (${french(to.operationDate)}) et le montant de la banque. Il reste à comptabiliser.`);
    if (accounting === "REPOST") {
      lines.push(
        `Dans les comptes : une écriture inverse du ${french(entry!.date)} annule l'ancienne, puis une nouvelle écriture est enregistrée au ${french(to.operationDate)} pour ${euros(to.amount.abs())}. L'ancienne reste visible dans le journal : rien n'est effacé.`,
      );
    }
    if (accounting === "REVERSE_DUPLICATE") {
      lines.push(`Dans les comptes : la ligne de la banque a déjà son écriture. Celle de la saisie faisait double emploi : une écriture inverse du ${french(entry!.date)} l'annule.`);
    }
    if (accounting === "DELETE_DUPLICATE_DRAFT") lines.push("Dans les comptes : la ligne de la banque a déjà son écriture. Le brouillon de la saisie est supprimé.");
    if (discardTargetDraft) lines.push("Le brouillon préparé pour la ligne de la banque est supprimé : l'écriture de la saisie prend sa place.");
    if (accounting === "UNCHANGED" && !entryOf(to) && !to.counterpartAccountId && from.counterpartAccountId) lines.push("La catégorie et le projet de la saisie sont repris sur la ligne de la banque.");
    if (from.reconciliation?.status === "IN_PROGRESS") lines.push("La saisie est retirée de la vérification avec la banque en cours.");
    const documents = await db.documentLink.count({ where: { objectType: "transaction", objectId: from.id } });
    if (documents > 0) lines.push(documents === 1 ? "La pièce jointe suit la ligne de la banque." : `Les ${documents} pièces jointes suivent la ligne de la banque.`);
    if (from.paymentAllocations.length > 0) lines.push("Les règlements de cotisations sont reportés sur la ligne de la banque, à sa date.");
    if (from.grantPayments.length > 0) lines.push("Les versements de subvention sont reportés sur la ligne de la banque.");
    if (from.reimbursementPayment) lines.push("La demande de remboursement reste « remboursée » : son paiement est désormais la ligne de la banque.");
    if ((entry?.settledCommitments.length ?? 0) > 0) {
      if (accounting === "REVERSE_DUPLICATE") lines.push("Un engagement soldé par la saisie redevient « à solder » : soldez-le de nouveau avec l'écriture de la ligne de la banque.");
      if (accounting === "REPOST") lines.push("L'engagement soldé par la saisie suit la nouvelle écriture.");
    }
    lines.push("Ce remplacement est définitif : il ne se défait pas.");
    return lines;
  }

  private async apply(db: Prisma.TransactionClient, plan: Plan, actorId: string): Promise<{ entryId?: string; reversedEntryId?: string }> {
    const { from, to, accounting } = plan;
    const sourceEntry = entryOf(from);
    const targetEntry = entryOf(to);
    const result: { entryId?: string; reversedEntryId?: string } = {};
    /** Écriture qui comptabilise le mouvement conservé, après remplacement. */
    let survivingEntryId = targetEntry?.id ?? null;

    if (from.reconciliation?.status === "IN_PROGRESS") {
      await db.transaction.update({ where: { id: from.id }, data: { reconciliationId: null, version: { increment: 1 } } });
    }

    // Les rattachements sont d'abord annulés sur la saisie, puis refaits sur la ligne de la banque une fois celle-ci seule.
    const now = new Date();
    const memberships = new Set<string>();
    for (const row of from.paymentAllocations) {
      await db.paymentAllocation.update({ where: { id: row.id }, data: { cancelledAt: now, cancelledBy: actorId, cancelReason: CANCEL_REASON } });
      memberships.add(row.membershipId);
    }
    for (const row of from.grantPayments) {
      await db.grantPayment.update({ where: { id: row.id }, data: { cancelledAt: now, cancelledBy: actorId, cancelReason: CANCEL_REASON } });
    }

    if (plan.discardTargetDraft) {
      await db.journalEntry.delete({ where: { id: targetEntry!.id } });
      survivingEntryId = null;
    }

    if (sourceEntry) {
      const match = from.matches[0]!;
      const link = (entryId: string) => db.treasuryMatch.create({ data: { transactionId: to.id, entryId, financialAccountId: to.financialAccountId, createdBy: actorId } });
      const unlink = async () => {
        if (sourceEntry.status === "DRAFT") await db.treasuryMatch.delete({ where: { id: match.id } });
        else await db.treasuryMatch.update({ where: { id: match.id }, data: { status: "ENDED", endedAt: now } });
      };

      if (accounting === "DELETE_DUPLICATE_DRAFT") {
        await db.journalEntry.delete({ where: { id: sourceEntry.id } });
      } else if (accounting === "REVERSE_DUPLICATE") {
        await this.entries.reverseWithin(db, sourceEntry.id, actorId);
        result.reversedEntryId = sourceEntry.id;
      } else if (accounting === "RELINK") {
        await unlink();
        await link(sourceEntry.id);
        survivingEntryId = result.entryId = sourceEntry.id;
      } else if (accounting === "REDATE_DRAFT") {
        await unlink();
        await db.journalEntry.update({ where: { id: sourceEntry.id }, data: { date: to.operationDate, version: { increment: 1 } } });
        if (!from.amount.equals(to.amount)) await this.rewriteAmounts(db, sourceEntry, to.amount.abs().toFixed(2));
        await link(sourceEntry.id);
        survivingEntryId = result.entryId = sourceEntry.id;
      } else if (accounting === "REPOST") {
        await this.entries.reverseWithin(db, sourceEntry.id, actorId);
        result.reversedEntryId = sourceEntry.id;
        const entryId = await this.copyEntry(db, sourceEntry, to, from.amount.equals(to.amount) ? null : to.amount.abs().toFixed(2), actorId);
        await link(entryId);
        await db.journalEntry.update({ where: { id: entryId }, data: { status: "POSTED", postedBy: actorId } });
        await this.followEntry(db, sourceEntry, entryId, actorId);
        survivingEntryId = result.entryId = entryId;
      }
    }

    // La ligne de la banque reprend le classement de la saisie quand c'est l'écriture de celle-ci qui la comptabilise,
    // ou quand elle n'était pas encore classée.
    const takesEntry = accounting === "RELINK" || accounting === "REDATE_DRAFT" || accounting === "REPOST";
    if (takesEntry || (!targetEntry && !to.counterpartAccountId && from.counterpartAccountId)) {
      const projectUsable = from.project?.status !== "ARCHIVED";
      await db.transaction.update({
        where: { id: to.id },
        data: { counterpartAccountId: from.counterpartAccountId, ...(projectUsable && { projectId: from.projectId }), version: { increment: 1 } },
      });
    }

    await db.transaction.update({ where: { id: from.id }, data: { replacedById: to.id, replacedAt: now, version: { increment: 1 } } });
    // Les rattachements annulés sur la saisie n'ont plus d'effet ; leurs copies visent le mouvement conservé.
    for (const row of from.paymentAllocations) {
      await db.paymentAllocation.create({
        data: { transactionId: to.id, membershipId: row.membershipId, amount: row.amount, kind: row.kind, note: row.note, createdBy: actorId },
      });
    }
    for (const row of from.grantPayments) {
      await db.grantPayment.create({
        data: { transactionId: to.id, grantId: row.grantId, scheduleId: row.scheduleId, amount: row.amount, note: row.note, createdBy: actorId },
      });
    }
    await this.refreshEffectiveDates(db, [...memberships]);

    if (from.reimbursementPayment) {
      await db.reimbursementPayment.update({
        where: { id: from.reimbursementPayment.id },
        data: { transactionId: to.id, ...(survivingEntryId && { entryId: survivingEntryId }) },
      });
    }
    await this.moveDocuments(db, "transaction", from.id, to.id);
    if (sourceEntry && survivingEntryId && survivingEntryId !== sourceEntry.id) await this.moveDocuments(db, "journal-entry", sourceEntry.id, survivingEntryId);
    return result;
  }

  /** Nouvelles lignes d'un brouillon à deux lignes (et à une ventilation au plus chacune) au montant de la banque. */
  private async rewriteAmounts(db: Prisma.TransactionClient, entry: LinkedEntry, amount: string): Promise<void> {
    for (const line of entry.lines) {
      await db.journalLine.update({ where: { id: line.id }, data: line.debit.gt(0) ? { debit: amount } : { credit: amount } });
      for (const allocation of line.allocations) await db.analyticalAllocation.update({ where: { id: allocation.id }, data: { amount } });
    }
  }

  /** Brouillon identique à l'écriture d'origine, à la date de la banque ; `amount` non nul remplace les montants. */
  private async copyEntry(db: Prisma.TransactionClient, original: LinkedEntry, to: Movement, amount: string | null, actorId: string): Promise<string> {
    const created = await db.journalEntry.create({
      data: {
        fiscalYearId: original.fiscalYearId,
        journalId: original.journalId,
        date: to.operationDate,
        label: original.label,
        reference: original.reference,
        createdBy: actorId,
        lines: {
          create: original.lines.map((line) => ({
            position: line.position,
            accountId: line.accountId,
            debit: amount !== null && line.debit.gt(0) ? amount : line.debit,
            credit: amount !== null && line.credit.gt(0) ? amount : line.credit,
            label: line.label,
            thirdPartyId: line.thirdPartyId,
            allocations: { create: line.allocations.map((a) => ({ projectId: a.projectId, amount: amount ?? a.amount })) },
          })),
        },
      },
      select: { id: true },
    });
    return created.id;
  }

  /** Ce qui désignait l'ancienne écriture suit la nouvelle : engagements soldés et dépenses affectées aux subventions. */
  private async followEntry(db: Prisma.TransactionClient, original: LinkedEntry, entryId: string, actorId: string): Promise<void> {
    for (const commitment of original.settledCommitments) {
      await db.commitment.update({ where: { id: commitment.id }, data: { settledEntryId: entryId } });
    }
    const lines = await db.journalLine.findMany({ where: { entryId }, include: { allocations: true } });
    for (const line of original.lines) {
      for (const allocation of line.allocations) {
        if (allocation.fundings.length === 0) continue;
        const next = lines.find((l) => l.position === line.position)!.allocations.find((a) => a.projectId === allocation.projectId)!;
        for (const funding of allocation.fundings) {
          await db.fundingExpenseAllocation.update({ where: { id: funding.id }, data: { cancelledAt: new Date(), cancelledBy: actorId, cancelReason: CANCEL_REASON } });
          await db.fundingExpenseAllocation.create({
            data: { grantId: funding.grantId, allocationId: next.id, amount: funding.amount, coFinancingReason: funding.coFinancingReason, createdBy: actorId },
          });
        }
      }
    }
  }

  /** Mode « adhésion effective à l'encaissement » : la date d'effet suit la date de la banque. */
  private async refreshEffectiveDates(db: Prisma.TransactionClient, membershipIds: string[]): Promise<void> {
    for (const id of membershipIds) {
      const membership = await db.membership.findUniqueOrThrow({ where: { id }, include: { campaign: true } });
      if (membership.status !== "EFFECTIVE" || membership.effectiveOrigin !== "PAYMENT") continue;
      const payments = await db.paymentAllocation.findMany({
        where: { membershipId: id, cancelledAt: null, kind: "PAYMENT" },
        select: { transaction: { select: { operationDate: true } } },
      });
      if (payments.length === 0) continue;
      const last = new Date(Math.max(...payments.map((p) => p.transaction.operationDate.getTime())));
      const { startsOn, endsOn } = membership.campaign;
      const effectiveOn = last < startsOn ? startsOn : last > endsOn ? endsOn : last;
      if (day(effectiveOn) !== day(membership.effectiveOn!)) {
        await db.membership.update({ where: { id }, data: { effectiveOn, version: { increment: 1 } } });
      }
    }
  }

  /** Déplace les liens de documents ; un document déjà lié à la destination y reste une seule fois. */
  private async moveDocuments(db: Prisma.TransactionClient, objectType: string, fromId: string, toId: string): Promise<void> {
    const links = await db.documentLink.findMany({ where: { objectType, objectId: fromId } });
    for (const link of links) {
      await db.documentLink.createMany({ data: [{ documentId: link.documentId, objectType, objectId: toId, createdBy: link.createdBy }], skipDuplicates: true });
      await db.documentLink.delete({ where: { id: link.id } });
    }
  }
}
