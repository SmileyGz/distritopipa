import { supabaseAdmin } from '@/lib/supabase'
import { getVIPStatus } from '@/lib/clients'

export type CommunityTier = 'Oro' | 'Plata' | 'Bronce' | 'Nuevo'

export function normalizePhone(raw: string | null | undefined): string {
  return String(raw || '').replace(/\D/g, '')
}

function toCommunityTier(totalSpent: number): CommunityTier {
  const { tier } = getVIPStatus(totalSpent)
  return tier === 'Ninguno' ? 'Nuevo' : tier
}

/**
 * Computes real VIP tiers for a set of phone numbers using Supabase orders
 * (non-cancelled) plus $40 MXN progress per approved community answer.
 */
export async function getCommunityTiersByPhones(
  rawPhones: string[]
): Promise<Map<string, CommunityTier>> {
  const result = new Map<string, CommunityTier>()
  const uniqueDigits = Array.from(
    new Set(rawPhones.map(normalizePhone).filter(Boolean))
  )

  if (uniqueDigits.length === 0) return result

  try {
    // 1. Fetch matching customers by phone
    const { data: customers } = await supabaseAdmin
      .from('customers')
      .select('id, phone')

    const customerIdToPhone = new Map<string, string>()
    const targetSet = new Set(uniqueDigits)

    for (const c of customers || []) {
      const digits = normalizePhone(c.phone)
      if (digits && targetSet.has(digits)) {
        customerIdToPhone.set(c.id, digits)
      }
    }

    const spendByPhone = new Map<string, number>()

    // 2. Fetch non-cancelled orders and sum spend by matching phone
    const { data: orders } = await supabaseAdmin
      .from('orders')
      .select('customer_id, customer_phone, total, total_mxn, status')
      .neq('status', 'cancelled')

    for (const o of orders || []) {
      const phoneFromCustomer = o.customer_id ? customerIdToPhone.get(o.customer_id) : undefined
      const phoneFromOrder = normalizePhone(o.customer_phone)
      const matchedPhone =
        phoneFromCustomer || (phoneFromOrder && targetSet.has(phoneFromOrder) ? phoneFromOrder : undefined)

      if (matchedPhone) {
        const amount = Number(o.total ?? o.total_mxn ?? 0) || 0
        spendByPhone.set(matchedPhone, (spendByPhone.get(matchedPhone) || 0) + amount)
      }
    }

    // 3. Add $40 progress per approved community answer
    const { data: answers } = await supabaseAdmin
      .from('community_posts')
      .select('customer_id')
      .eq('status', 'approved')
      .not('parent_id', 'is', null)

    for (const a of answers || []) {
      const digits = normalizePhone(a.customer_id)
      if (digits && targetSet.has(digits)) {
        spendByPhone.set(digits, (spendByPhone.get(digits) || 0) + 40)
      }
    }

    for (const digits of uniqueDigits) {
      result.set(digits, toCommunityTier(spendByPhone.get(digits) || 0))
    }
  } catch (err) {
    console.error('Error computing community VIP tiers:', err)
  }

  return result
}
