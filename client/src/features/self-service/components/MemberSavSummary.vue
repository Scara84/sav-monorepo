<template>
  <section class="member-sav-summary border rounded p-4 bg-white" data-testid="sav-summary">
    <div class="flex flex-wrap items-baseline justify-between gap-4">
      <h1 class="text-2xl font-semibold">{{ detail.reference }}</h1>
      <span class="rounded-full bg-amber-100 px-3 py-1 text-sm text-amber-950">
        <span aria-hidden="true">{{ statusIcon(detail.status) }}</span>
        <span class="ml-1">{{ statusLabel(detail.status) }}</span>
      </span>
    </div>
    <p class="mt-2 text-sm text-gray-600">
      Reçu le {{ formatDate(detail.receivedAt) }}
      <span v-if="detail.totalAmountCents != null" class="ml-3">
        · Montant : <strong>{{ formatEur(detail.totalAmountCents) }}</strong>
      </span>
    </p>
    <div v-if="detail.shopCode && !detail.member" class="mt-4 rounded border p-3">
      <h2 class="font-semibold">Votre code de réduction boutique</h2>
      <p class="mt-1">
        Code initial <strong>{{ detail.shopCode.code }}</strong>, émis pour
        {{ formatEur(detail.shopCode.amountCents) }} TTC. Après un achat inférieur à ce montant, la boutique envoie le code du solde à votre adresse e-mail.
      </p>
    </div>
    <p v-else-if="detail.shopCodeUnavailable && !detail.member" class="mt-4 text-sm">
      Le suivi du code boutique est temporairement indisponible. Rechargez la fiche pour réessayer.
    </p>
  </section>
</template>

<script setup lang="ts">
import { statusIcon, statusLabel } from '@/shared/utils/sav-status-icons'
import type { MemberSavDetail } from '../composables/useMemberSavDetail'

defineProps<{ detail: MemberSavDetail }>()

function formatEur(cents: number): string {
  if (!Number.isFinite(cents)) return '—'
  return (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })
}
function formatDate(iso: string): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    })
  } catch {
    return iso
  }
}
</script>
