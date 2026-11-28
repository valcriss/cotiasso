import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { mockAuth } from '../testing/auth-mock';
import { DialogTester, NO_MATERIAL_ANIMATIONS } from '../testing/dialog-harness';
import { Dialogs } from '../ui/dialogs.service';
import { ReplaceDialog } from './replace-dialog';

@Component({ template: '' })
class Host {}

const saisie = { id: 't1', operationDate: '2026-11-27', amount: '-6.29', label: 'Gestion de compte' };
const bank = { id: 't2', operationDate: '2026-11-12', amount: '-6.29', label: 'BOUQUET LIBERTE', sameAmount: true, accounting: 'NONE' };

describe('Réunir une saisie avec la ligne de la banque (ADR 0037)', () => {
  let controller: HttpTestingController;
  let fixture: ReturnType<typeof TestBed.createComponent<Host>>;
  let ui: DialogTester;

  const settle = async () => {
    await new Promise<void>((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const open = async (candidates: object[]) => {
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideHttpClient(), provideHttpClientTesting(), mockAuth(['transactions:manage', 'entries:create', 'entries:post']), NO_MATERIAL_ANIMATIONS],
    }).compileComponents();
    controller = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(Host);
    ui = new DialogTester(settle);
    const result = TestBed.inject(Dialogs).open(ReplaceDialog, { data: { transaction: saisie, accountName: "Caisse d'épargne" } });
    await settle();
    controller.expectOne('/api/transactions/t1/replacement-candidates').flush(candidates);
    await settle();
    return { result };
  };
  const pick = async (blockers: string[], consequences: string[]) => {
    ui.field<HTMLElement>('mat-radio-button').querySelector('input')!.click();
    await settle();
    controller.expectOne('/api/transactions/t1/replacement-preview?targetId=t2').flush({ blockers, consequences });
    await settle();
  };

  afterEach(() => {
    ui.closeAll();
    controller.verify();
  });

  it('sans ligne de la banque, dit quoi faire en premier et ne permet pas de valider', async () => {
    await open([]);
    expect(ui.text).toContain('Importez d’abord le relevé de la banque');
    expect(ui.button('Réunir les deux mouvements').disabled).toBe(true);
  });

  it('montre les conséquences avant de permettre la confirmation, puis envoie la ligne choisie', async () => {
    const { result } = await open([bank]);
    expect(ui.button('Réunir les deux mouvements').disabled).toBe(true);
    await pick([], ['La saisie disparaît des mouvements du compte.']);
    expect(ui.text).toContain('La saisie disparaît des mouvements du compte.');
    await ui.submit();
    const request = controller.expectOne('/api/transactions/t1/replace');
    expect(request.request.body).toEqual({ targetId: 't2' });
    request.flush({ transaction: { id: 't2' } });
    await settle();
    expect(await result).toEqual({ transaction: { id: 't2' } });
  });

  it('un empêchement est expliqué, et rien ne peut être envoyé', async () => {
    await open([{ ...bank, sameAmount: false }]);
    expect(ui.text).toContain('montant différent');
    await pick(['La période comptable de la saisie est fermée.'], []);
    expect(ui.error).toContain('La période comptable de la saisie est fermée.');
    expect(ui.button('Réunir les deux mouvements').disabled).toBe(true);
    await ui.submit(); // controller.verify() prouve qu'aucune requête n'est partie
  });
});
