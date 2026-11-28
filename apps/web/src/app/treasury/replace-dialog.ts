import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatRadioModule } from '@angular/material/radio';
import { AdminApiService, type ReplacementCandidateInfo, type ReplacementPreviewInfo, type ReplacementResultInfo, type TransactionInfo } from '../admin/admin-api.service';
import { formatEuroAmount } from '../accounting/amount';
import { describeHttpError } from '../auth/error-messages';
import { FormDialog } from '../ui/form-dialog';
import { FrDatePipe } from '../ui/fr-date.pipe';

export interface ReplaceDialogData {
  transaction: TransactionInfo;
  accountName: string;
}

/**
 * La saisie faite à la main et une ligne du relevé de la banque sont le même mouvement (ADR 0037) : la ligne de la banque
 * reste (date et montant), la saisie disparaît du compte. Ce qui va se passer est montré avant de confirmer.
 */
@Component({
  selector: 'app-replace-dialog',
  imports: [FrDatePipe, ReactiveFormsModule, FormDialog, MatRadioModule],
  styles: `
    mat-radio-group {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 260px;
      overflow-y: auto;
      /* Les boutons radio ont une zone tactile plus haute que leur ligne : sans cette marge, la liste défile pour rien. */
      padding: 4px 0;
      flex-shrink: 0;
    }
    .choice {
      white-space: normal;
    }
    ul {
      margin: 4px 0 0;
      padding-left: 20px;
    }
    li {
      margin-bottom: 4px;
    }
  `,
  template: `
    <form [formGroup]="form" (ngSubmit)="save()" novalidate>
      <app-form-dialog
        title="Réunir avec la ligne de la banque"
        description="Vous avez saisi ce mouvement à la main et il figure aussi dans le relevé de la banque ? Choisissez la ligne de la banque : elle seule restera sur le compte, avec sa date et son montant."
        submitLabel="Réunir les deux mouvements"
        [dirty]="form.dirty"
        [busy]="busy()"
        [submitDisabled]="!ready()"
        [error]="error()"
      >
        <p class="summary">
          Votre saisie : <strong>{{ data.transaction.label }}</strong><br />
          <span class="muted">{{ data.transaction.operationDate | frDate }} · {{ amount(data.transaction.amount) }} · {{ data.accountName }}</span>
        </p>
        @if (loading()) {
          <p class="muted">Recherche des lignes venues de la banque…</p>
        } @else if (candidates().length === 0) {
          <p class="muted">
            Aucune ligne venue de la banque ne peut correspondre sur ce compte. Importez d’abord le relevé de la banque
            (bouton « Importer le relevé de ma banque »), puis revenez ici.
          </p>
        } @else {
          <mat-radio-group formControlName="targetId" aria-label="Ligne de la banque" (change)="choose($event.value)">
            @for (candidate of candidates(); track candidate.id) {
              <mat-radio-button class="choice" [value]="candidate.id">
                {{ candidate.operationDate | frDate }} · {{ candidate.label }} · {{ amount(candidate.amount) }}
                @if (!candidate.sameAmount) {
                  <strong>(montant différent)</strong>
                }
              </mat-radio-button>
            }
          </mat-radio-group>
        }
        <div aria-live="polite">
          @if (checking()) {
            <p class="muted">Vérification de ce qui va se passer…</p>
          } @else if (preview(); as plan) {
            @if (plan.blockers.length > 0) {
              <div class="alert" role="alert">
                <p>Ces deux mouvements ne peuvent pas être réunis pour l’instant. Rien n’a été modifié.</p>
                <ul>
                  @for (blocker of plan.blockers; track blocker) {
                    <li>{{ blocker }}</li>
                  }
                </ul>
              </div>
            } @else {
              <p><strong>Ce qui va se passer</strong></p>
              <ul>
                @for (line of plan.consequences; track line) {
                  <li>{{ line }}</li>
                }
              </ul>
            }
          }
        </div>
      </app-form-dialog>
    </form>
  `,
})
export class ReplaceDialog {
  private readonly api = inject(AdminApiService);
  private readonly reference = inject<MatDialogRef<ReplaceDialog, ReplacementResultInfo>>(MatDialogRef);
  private readonly fb = inject(FormBuilder).nonNullable;
  protected readonly data = inject<ReplaceDialogData>(MAT_DIALOG_DATA);
  protected readonly amount = formatEuroAmount;

  protected readonly candidates = signal<ReplacementCandidateInfo[]>([]);
  protected readonly preview = signal<ReplacementPreviewInfo | null>(null);
  protected readonly loading = signal(true);
  protected readonly checking = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly form = this.fb.group({ targetId: [''] });
  /** Une réponse tardive pour une ligne qui n'est plus choisie est ignorée. */
  private requestSeq = 0;

  constructor() {
    void this.load();
  }

  protected ready(): boolean {
    const plan = this.preview();
    return !!plan && !this.checking() && plan.blockers.length === 0;
  }

  protected async choose(targetId: string): Promise<void> {
    const seq = ++this.requestSeq;
    this.preview.set(null);
    this.error.set(null);
    this.checking.set(true);
    try {
      const plan = await this.api.replacementPreview(this.data.transaction.id, targetId);
      if (seq === this.requestSeq) this.preview.set(plan);
    } catch (failure) {
      if (seq === this.requestSeq) this.error.set(describeHttpError(failure, 'La vérification n’a pas abouti. Choisissez de nouveau la ligne.').message);
    } finally {
      if (seq === this.requestSeq) this.checking.set(false);
    }
  }

  protected async save(): Promise<void> {
    if (!this.ready()) return;
    this.error.set(null);
    this.busy.set(true);
    try {
      this.reference.close(await this.api.replaceTransaction(this.data.transaction.id, this.form.getRawValue().targetId));
    } catch (failure) {
      this.error.set(describeHttpError(failure, 'Les deux mouvements n’ont pas pu être réunis. Rien n’a été modifié : réessayez dans un instant.').message);
    } finally {
      this.busy.set(false);
    }
  }

  private async load(): Promise<void> {
    try {
      this.candidates.set(await this.api.replacementCandidates(this.data.transaction.id));
    } catch (failure) {
      this.error.set(describeHttpError(failure, 'Impossible de chercher les lignes de la banque. Réessayez dans un instant.').message);
    } finally {
      this.loading.set(false);
    }
  }
}
