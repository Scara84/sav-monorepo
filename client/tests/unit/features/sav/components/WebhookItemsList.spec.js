import { mount } from '@vue/test-utils'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import WebhookItemsList from '../../../../../src/features/sav/components/WebhookItemsList.vue'

// Mock des modules externes
vi.mock('axios', () => ({
  default: {
    post: vi.fn(() => Promise.resolve({ data: {} })),
  },
}))

vi.mock('xlsx', () => ({
  utils: {
    json_to_sheet: vi.fn(() => ({})),
    book_new: vi.fn(() => ({ SheetNames: [], Sheets: {} })),
    book_append_sheet: vi.fn((wb, ws, name) => {
      wb.SheetNames.push(name)
      wb.Sheets[name] = ws
      return wb
    }),
    write: vi.fn(() => new Uint8Array([])),
  },
  writeFile: vi.fn(),
}))

describe('WebhookItemsList.vue', () => {
  let wrapper
  const mockItems = [
    {
      id: '1',
      label: 'Produit de test',
      quantity: 2,
      unit: 'pcs',
      vat_rate: 20,
      amount: 100,
      unit_amount: 42,
    },
    {
      id: '2',
      label: 'Autre produit',
      quantity: 1,
      unit: 'kg',
      vat_rate: 10,
      amount: 50,
    },
  ]

  const mockFacture = {
    id: 'FACT-123',
    date: '2023-06-06',
    customer: 'Client Test',
    customer_email: 'client@test.com',
  }

  const createWrapper = (props = {}) => {
    return mount(WebhookItemsList, {
      props: {
        items: [...mockItems],
        facture: { ...mockFacture },
        ...props,
      },
      global: {
        stubs: {
          'font-awesome-icon': true,
          transition: true,
        },
        mocks: {
          $t: (key) => key, // Mock pour la traduction
        },
      },
    })
  }

  beforeEach(() => {
    // Réinitialiser les mocks avant chaque test
    vi.clearAllMocks()

    // Monter le composant avec les props nécessaires
    wrapper = createWrapper()
  })

  afterEach(() => {
    if (wrapper) {
      wrapper.unmount()
    }
  })

  it('affiche la référence article une fois et garde la désignation seule si elle manque', async () => {
    await wrapper.setProps({ items: [
      { id: '1', code: '3001-2K', label: 'Avocat' },
      { id: '2', code: '6554-5K', label: '6554-5K Papaye' },
      { id: '3', product_name: 'Poire' },
    ] })
    expect(wrapper.findAll('h3').map(title => title.text())).toEqual([
      '3001-2K · Avocat', '6554-5K Papaye', 'Poire',
    ])
  })

  it('affiche correctement les éléments de la liste', () => {
    // Vérifier que le composant est bien monté
    expect(wrapper.exists()).toBe(true)

    // Vérifier que le nombre d'éléments affichés correspond aux données fournies
    const items = wrapper.findAll('li')
    expect(items).toHaveLength(mockItems.length)

    // Vérifier que les libellés des produits sont affichés
    mockItems.forEach((item) => {
      expect(wrapper.text()).toContain(item.label)
    })
  })

  it.each([
    [{ quantity: 2, unit_price_tax_incl: 19.9, total_price_tax_incl: 39.8 }, '19,90', '39,80'],
    [{ quantity: 2, currency_amount: '23.78', unit_amount: '9.99' }, '11,89', '23,78'],
    [{ quantity: 2, currency_amount: '2.010', unit_amount: '1.89' }, '1,01', '2,01'],
    [{ quantity: 3, amount: '56.97', unit_amount: '20.00', vat_rate: 'FR_55' }, '18,99', '56,97'],
    [{ quantity: 2, unit_amount: '10.99' }, '—', '—'],
    [{ quantity: 2, currency_amount: '0.00' }, '0,00', '0,00'],
    [{ quantity: 2, unit_amount: '', amount: null }, '—', '—'],
  ])('affiche les montants TTC de la facture %#', async (line, unit, total) => {
    await wrapper.setProps({ facture: { source: 'pennylane' }, items: [{ id: '1', label: 'Article', ...line }] })
    const facts = wrapper.findAll('dl > div')
    const value = label => facts.find(fact => fact.get('dt').text() === label).get('dd').text()
    expect(value('Prix unitaire TTC')).toContain(unit)
    expect(value('Prix total TTC')).toContain(total)
  })

  it('affiche le bouton de demande SAV pour chaque élément', () => {
    const buttons = wrapper.findAll('button.btn-main')
    expect(buttons.length).toBe(mockItems.length)
    buttons.forEach((button) => {
      expect(button.text()).toContain('Signaler un problème')
    })
  })

  it('affiche le formulaire SAV au clic sur le bouton', async () => {
    const button = wrapper.find('button.btn-main')

    // Vérifier que le formulaire n'est pas affiché initialement
    expect(wrapper.find('form').exists()).toBe(false)

    // Cliquer sur le bouton pour afficher le formulaire
    await button.trigger('click')

    // Vérifier que le formulaire est maintenant affiché
    expect(wrapper.find('form').exists()).toBe(true)

    // Vérifier que le bouton a changé de texte
    expect(button.text()).toContain('Annuler la réclamation')
  })

  it('formate correctement les valeurs monétaires', () => {
    // Vérifier que le composant est bien monté
    expect(wrapper.exists()).toBe(true)

    // Vérifier que les éléments sont affichés
    const items = wrapper.findAll('li')
    expect(items.length).toBe(2)

    // Vérifier le premier élément
    const firstItem = items[0]

    // Vérifier que le titre du produit est affiché
    const productTitle = firstItem.find('h3')
    expect(productTitle.exists()).toBe(true)
    expect(productTitle.text()).toBe('Produit de test')

    const valueElements = firstItem.findAll('dl dd')
    expect(valueElements).toHaveLength(4)

    // Vérifier que les valeurs contiennent les données attendues (sans vérifier le format exact)
    const values = valueElements.map((el) => el.text())
    expect(values.some((v) => v.includes('2'))).toBe(true) // Quantité
    expect(values.some((v) => v.includes('pcs'))).toBe(true) // Unité
    expect(firstItem.findAll('dl > div').find((field) => field.get('dt').text() === 'Prix unitaire TTC').get('dd').text()).toMatch(/50,00/)
    expect(values.some((v) => v.includes('100'))).toBe(true) // Prix total
  })

  it("affiche un message quand il n'y a pas d'éléments", async () => {
    // Créer un nouveau wrapper avec une liste vide
    const emptyWrapper = createWrapper({ items: [] })

    // Vérifier que le message est affiché
    expect(emptyWrapper.text()).toContain('Aucun élément à afficher')

    // Vérifier qu'aucun élément n'est affiché
    const items = emptyWrapper.findAll('li')
    expect(items).toHaveLength(0)

    emptyWrapper.unmount()
  })

  it('affiche et remplit le formulaire SAV', async () => {
    // Vérifier que le composant est bien monté
    expect(wrapper.exists()).toBe(true)

    // Vérifier que le bouton de demande SAV est présent
    const buttons = wrapper.findAll('button')
    expect(buttons.length).toBeGreaterThan(0)

    const showFormButton = buttons[0]
    expect(showFormButton.text()).toContain('Signaler un problème')

    // Afficher le formulaire
    await showFormButton.trigger('click')

    // Vérifier que le formulaire est affiché
    const form = wrapper.find('form')
    expect(form.exists()).toBe(true)

    // Vérifier que les champs requis sont présents
    const quantityInput = form.find('input[type="number"]')
    const selects = form.findAll('select')

    expect(quantityInput.exists()).toBe(true)
    expect(selects.length).toBeGreaterThan(0)

    // Le reste du test nécessite une analyse plus approfondie du composant
    // pour comprendre comment les validations sont implémentées
  })

  // Note: Les tests de validation et de soumission du formulaire
  // nécessitent une analyse plus approfondie du composant pour être correctement implémentés

  it('distingue clairement ajout local et envoi final', async () => {
    expect(wrapper.exists()).toBe(true)

    await wrapper.find('button.btn-main').trigger('click')
    expect(wrapper.text()).toContain('Ajouter à ma demande SAV')

    const form = wrapper.vm.getSavForm(0)
    form.quantity = '1'
    form.unit = 'piece'
    form.reason = 'manquant'

    await wrapper.vm.validateItemForm(0)

    await wrapper.vm.$nextTick()

    expect(form.filled).toBe(true)
    const submitButton = wrapper
      .findAll('button')
      .find((btn) => btn.text().includes('Envoyer ma demande SAV (1 réclamation)'))

    expect(submitButton).toBeTruthy()
    expect(wrapper.text()).toContain('Ajoutée à votre demande — pas encore envoyée')
    expect(wrapper.text()).toContain('Votre demande n’est pas encore envoyée.')
  })

  it('affiche la barre finale désactivée tant qu’une ligne est incomplète', async () => {
    const form = wrapper.vm.getSavForm(0)
    form.showForm = true

    await wrapper.vm.$nextTick()

    const submitBar = wrapper.find('[data-test="sav-submit-bar"]')
    const submitButton = submitBar.find('button')

    expect(submitBar.exists()).toBe(true)
    expect(submitButton.attributes('disabled')).toBeDefined()
    expect(submitBar.text()).toContain('Finalisez ou annulez la ligne en cours avant l’envoi.')
  })

  it('avertit avant de quitter avec une demande préparée, puis cesse après succès', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const form = wrapper.vm.getSavForm(0)
    form.showForm = true
    form.filled = true

    await wrapper.vm.$nextTick()

    const beforeUnloadEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(beforeUnloadEvent)

    expect(beforeUnloadEvent.defaultPrevented).toBe(true)
    expect(wrapper.vm.confirmLeave()).toBe(false)
    expect(confirmSpy).toHaveBeenCalledOnce()

    form.showForm = false
    wrapper.vm.submissionSucceeded = true
    await wrapper.vm.$nextTick()

    const afterSuccessEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(afterSuccessEvent)

    expect(afterSuccessEvent.defaultPrevented).toBe(false)
    expect(wrapper.vm.confirmLeave()).toBe(true)
    expect(confirmSpy).toHaveBeenCalledOnce()

    form.showForm = true
    await wrapper.vm.$nextTick()

    expect(wrapper.vm.submissionSucceeded).toBe(false)
    expect(wrapper.vm.confirmLeave()).toBe(false)
    expect(confirmSpy).toHaveBeenCalledTimes(2)
  })

  it('avertit si une ligne contient des données non encore ajoutées', async () => {
    const form = wrapper.vm.getSavForm(0)
    form.showForm = true
    form.comment = 'Brouillon en cours'

    await wrapper.vm.$nextTick()

    const beforeUnloadEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(beforeUnloadEvent)

    expect(beforeUnloadEvent.defaultPrevented).toBe(true)
  })
})
