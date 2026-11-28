# ADR 0037 — Réunir une saisie manuelle et la ligne de la banque

Statut : retenu (28 novembre 2026), demandé par l'utilisateur ; la correction de la date dans les comptes (option A ci-dessous) a été choisie après analyse d'impact. **À faire relire par le trésorier du pilote et l'expert-comptable.**

## Contexte

Un mouvement saisi à la main puis importé du relevé à une autre date figure deux fois sur le compte. L'import ne propose le rapprochement qu'à ±5 jours (ADR 0015). Une saisie déjà reliée à une écriture ne se supprime pas (ADR 0017), même après « Annuler l'opération » : elle restait comptée dans le solde.

## Décision

- **La ligne de la banque reste**, avec sa date, son montant et son identifiant (idempotence des imports). La saisie manuelle est **remplacée** par elle (`Transaction.replacedById`) : elle disparaît des listes et de tous les calculs (soldes, vue d'ensemble, vérification avec la banque, reprise, rattachements, candidats d'import) et devient introuvable par l'API. Elle n'est **pas effacée** : l'historique des écritures et des rattachements la désigne. Les données brutes d'import ne sont pas touchées. Le remplacement est **définitif**.
- **Une écriture comptabilisée n'est jamais réécrite.** Options étudiées : **A**, contrepasser puis réenregistrer à la date de la banque ; **B**, rattacher l'écriture telle quelle en gardant sa date. **A est retenue** : le solde comptable suit la banque, et la correction reste lisible.

| Situation de la saisie | Effet dans les comptes |
|---|---|
| Pas enregistrée | Aucun ; catégorie et projet repris si la ligne de la banque n'en a pas |
| Écriture déjà à la bonne date et au bon montant | Rattachée telle quelle |
| Brouillon | Prend la date et le montant de la banque (un brouillon de la ligne de la banque est supprimé) |
| Comptabilisée, date ou montant différent | Contrepassation à la date d'origine, puis nouvelle écriture comptabilisée à la date de la banque (mêmes comptes, tiers et ventilation) |
| La ligne de la banque a une écriture au moins aussi avancée | Celle de la saisie fait double emploi : contrepassée, ou supprimée si brouillon |

- **Suivent la ligne de la banque** : pièces jointes ; règlements de cotisations et versements de subvention (annulés avec un motif puis refaits ; la date d'adhésion effective « à l'encaissement » est recalculée) ; paiement d'une demande de remboursement ; engagement soldé et dépenses affectées à une subvention quand l'écriture est refaite.
- **Refusé, sans rien modifier** : virement interne ; saisie déjà vérifiée avec la banque ; période fermée ou clôturée quand l'écriture doit changer ; date de la banque dans une autre période quand l'écriture doit y être déplacée ; montant différent avec une écriture répartie sur plusieurs lignes ; remboursement avec un montant différent ; rattachements qui dépasseraient le montant de la ligne de la banque, ou liés à une subvention clôturée ou à une inscription annulée ; dépense affectée à une subvention dont l'écriture serait annulée ou changerait de montant. Une saisie pointée dans une vérification **en cours** en est retirée.

## Garanties en base

`transaction_replacement_guard` : seule une saisie manuelle sans identifiant bancaire se remplace, par une ligne de la banque du même compte et de même sens, non elle-même remplacée ; la saisie ne doit plus avoir de liaison active, de virement, de pointage ni de rattachement actif ; une fois remplacée elle ne change plus et ne se supprime pas ; aucune nouvelle liaison, aucun virement ni rattachement ne peut la viser. `reimbursement_payment_guard` admet **une seule** modification : le paiement suit la ligne qui remplace son mouvement, au même montant.

## Mise en œuvre

`TransactionReplacementService` : `GET /transactions/:id/replacement-candidates` (même compte et même sens, **sans limite de dates**, même montant puis dates proches), `GET …/replacement-preview?targetId=` (le **même calcul** que l'exécution : empêchements et conséquences en phrases courantes), `POST …/replace` (une seule transaction SQL). Droits : `transactions:manage`, `entries:create` et `entries:post`. Audit `transaction.replaced`, sans montant. Web : « C'est un doublon de la banque… » dans le menu d'une saisie manuelle (`treasury/replace-dialog.ts`), qui montre les conséquences avant confirmation. Tests : `transaction-replacement.test.ts`, `reimbursements.test.ts`, `replace-dialog.spec.ts`.

**Toute nouvelle requête sur `Transaction` doit exclure les mouvements remplacés** (`replacedById: null`).

## Limites

Pas de défaisance. Deux périodes comptables différentes ne sont pas prises en charge quand une écriture doit être déplacée. La fenêtre de ±5 jours de l'import est inchangée.
