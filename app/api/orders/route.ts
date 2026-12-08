// app/api/orders/route.ts
// ─────────────────────────────────────────────────────────────
// POST /api/orders
// Creates a booking order and returns payment instructions.
// Flow:
//   1. Customer selects products + delivery zone on the shelf
//   2. POST here with cart + contact info
//   3. We calculate anticipo (25% of total)
//   4. Return CLABE + amount for bank transfer, or Clip payment link
//   5. Webhook from payment provider hits PATCH /api/orders/:id/confirm
//   6. Confirmed order triggers WhatsApp contact from you
// ─────────────────────────────────────────────────────────────

import { NextResponse, NextRequest } from 'next/server'
import { createClient } from '@supabase/supabase-js'

import { sendEmail } from '@/lib/email'
import { getBrandedEmailHtml, renderOrderSummaryHtml } from '@/lib/email-templates'
import { isValidAdminRequest } from '@/lib/auth'
import { BANK_CONFIG } from '@/lib/config'

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://dummy.supabase.co',
  process.env.SUPABASE_SERVICE_ROLE_KEY || 'dummy'
)

type CartItem = {
  product_id: string
  name: string
  qty: number
  unit_price: number
  color?: string
  size?: string
  bundle_price?: number
  bundle_qty?: number  // if customer selected 2x or 3x bundle
}

type OrderBody = {
  order_id?: string
  is_draft?: boolean
  items: CartItem[]
  delivery_zone: 'pickup' | 'zone1' | 'zone2'
  customer_name: string
  customer_phone: string     // WhatsApp number
  customer_email?: string
  delivery_address?: string
  delivery_notes?: string
  order_notes?: string
  customer_notes?: string
  is_night?: boolean         // after 8pm flag
  payment_preference?: 'anticipo' | 'total' | 'spei'
}

export async function POST(req: NextRequest) {
  let body: OrderBody
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 })
  }

  const {
    order_id,
    is_draft = false,
    items,
    delivery_zone,
    customer_name,
    customer_phone,
    customer_email,
    delivery_address,
    delivery_notes,
    is_night = false,
    payment_preference = 'anticipo',
  } = body

  // Validate
  if (!items?.length) return NextResponse.json({ error: 'Carrito vacío.' }, { status: 400 })
  if (!customer_phone) return NextResponse.json({ error: 'Teléfono requerido.' }, { status: 400 })
  if (!delivery_zone) return NextResponse.json({ error: 'Selecciona opción de entrega.' }, { status: 400 })

  // Validate prices against database to prevent client-side price tampering (V-05)
  const productIds = items.map((i: any) => i.product_id).filter(Boolean)
  let verifiedItems = items
  let subtotal = 0

  if (productIds.length > 0) {
    const { data: dbProducts } = await supabase
      .from('products')
      .select('id, price_mxn, bundle_pricing')
      .in('id', productIds)

    const productMap = new Map((dbProducts || []).map((p: any) => [p.id, p]))

    // Count total quantities per product across the order
    const productCounts = new Map<string, number>()
    for (const item of items) {
      if (item.product_id) {
        productCounts.set(item.product_id, (productCounts.get(item.product_id) || 0) + (item.qty || 1))
      }
    }

    verifiedItems = items.map((item: any) => {
      const dbProduct = productMap.get(item.product_id)
      const realPrice = dbProduct ? Number(dbProduct.price_mxn) || item.unit_price : item.unit_price
      const qty = item.qty || item.quantity || 1
      let calculatedBundlePrice = item.bundle_price

      // Calculate or verify bundle discount directly on the server from dbProduct
      if (dbProduct && dbProduct.bundle_pricing) {
        let bp = dbProduct.bundle_pricing
        if (typeof bp === 'string') {
          try { bp = JSON.parse(bp) } catch (e) { bp = [] }
        }
        if (Array.isArray(bp) && bp.length > 0) {
          const totalQty = productCounts.get(item.product_id) || qty
          if (totalQty > 1) {
            let remainingQty = totalQty
            let bestPriceTotal = 0
            const tiers = [...bp].sort((a: any, b: any) => (Number(b.qty) || 0) - (Number(a.qty) || 0))
            for (const tier of tiers) {
              const tierQty = Number(tier.qty) || 0
              const tierPrice = Number(tier.price) || 0
              if (tierQty > 0 && remainingQty >= tierQty) {
                const bundles = Math.floor(remainingQty / tierQty)
                bestPriceTotal += bundles * tierPrice
                remainingQty %= tierQty
              }
            }
            bestPriceTotal += remainingQty * realPrice
            const baseTotal = totalQty * realPrice
            if (bestPriceTotal < baseTotal) {
              const proportion = qty / totalQty
              calculatedBundlePrice = Math.round(bestPriceTotal * proportion * 100) / 100
            }
          }
        }
      }

      return {
        ...item,
        unit_price: realPrice,
        bundle_price: calculatedBundlePrice
      }
    })

    subtotal = verifiedItems.reduce((sum: number, item: any) => {
      const standardPrice = item.unit_price * (item.qty || item.quantity || 1)
      const itemPrice = (item.bundle_price !== undefined && item.bundle_price > 0 && item.bundle_price <= standardPrice)
        ? item.bundle_price
        : standardPrice
      return sum + itemPrice
    }, 0)
  } else {
    subtotal = items.reduce((sum: number, item: any) => sum + (item.unit_price * (item.qty || item.quantity || 1)), 0)
  }

  let delivery_fee = 0
  if (delivery_zone !== 'pickup') {
    if (is_night) {
      delivery_fee = delivery_zone === 'zone1' ? 80 : 100
    } else {
      delivery_fee = delivery_zone === 'zone1' ? 50 : 80
    }
  }
  const total = subtotal + delivery_fee
  
  // Amount to charge via MP / bank
  let anticipo = delivery_zone === 'pickup' ? 0 : 50
  if (payment_preference === 'total' || (delivery_zone === 'pickup' && payment_preference === 'spei')) {
    anticipo = total
  }

  // Upsert customer (create or find by phone or email)
  let customer: any = null
  const cleanPhone = customer_phone.trim().replace(/\D/g, '') || customer_phone.trim()
  try {
    const { data: existingByPhone } = await supabase
      .from('customers')
      .select('id, current_tier_id')
      .or(`phone.eq.${cleanPhone},phone.eq.${customer_phone.trim()}`)
      .maybeSingle()

    if (existingByPhone) {
      customer = existingByPhone
      const updates: Record<string, any> = { first_name: customer_name.trim() }
      if (customer_email?.trim()) updates.email = customer_email.trim()
      await supabase.from('customers').update(updates).eq('id', existingByPhone.id)
    } else if (customer_email?.trim()) {
      const { data: existingByEmail } = await supabase
        .from('customers')
        .select('id, current_tier_id')
        .eq('email', customer_email.trim())
        .maybeSingle()

      if (existingByEmail) {
        customer = existingByEmail
        const updates: Record<string, any> = { first_name: customer_name.trim(), phone: cleanPhone }
        await supabase.from('customers').update(updates).eq('id', existingByEmail.id)
      }
    }

    if (!customer) {
      const { data: newCust, error: insErr } = await supabase
        .from('customers')
        .insert({
          phone: cleanPhone,
          first_name: customer_name.trim(),
          email: customer_email?.trim() || null,
        })
        .select('id, current_tier_id')
        .maybeSingle()

      if (!insErr && newCust) {
        customer = newCust
      }
    }
  } catch (err) {
    console.error('Customer lookup/insert error:', err)
  }

  // Create the order with resilient schema fallback
  const rawNotes = (delivery_notes || (body as any).order_notes || (body as any).customer_notes || '').trim()

  // Ensure notes are also saved inside delivery_address so they are never lost even if delivery_notes column is missing
  const addressWithNotes = rawNotes
    ? (delivery_address ? `${delivery_address} [Notas: ${rawNotes}]` : `[Notas: ${rawNotes}]`)
    : delivery_address

  const baseOrderData: Record<string, any> = {
    customer_id: customer?.id,
    customer_email,
    items: verifiedItems,
    subtotal,
    delivery_zone,
    delivery_address: addressWithNotes,
    is_night,
    delivery_fee,
    total,
    payment_mode: (payment_preference === 'total' || (delivery_zone === 'pickup' && payment_preference === 'spei'))
      ? 'full_prepay'
      : (delivery_zone === 'pickup' ? 'pickup_cash' : 'deposit'),
    anticipo_amount: anticipo,
    anticipo_status: 'pending',
    fulfillment_type: delivery_zone === 'pickup' ? 'pickup' : 'delivery',
    status: 'new',
  }

  let orderResult: any = null
  let orderError: any = null

  // If order_id is provided, update the existing pre-captured order
  if (order_id) {
    if (rawNotes) {
      const attemptUpdate = await supabase
        .from('orders')
        .update({
          ...baseOrderData,
          delivery_notes: rawNotes,
          updated_at: new Date().toISOString(),
        })
        .eq('id', order_id)
        .select('id, order_number, created_at')
        .single()
      orderResult = attemptUpdate.data
      orderError = attemptUpdate.error
    }
    if (!orderResult) {
      const attemptFallbackUpdate = await supabase
        .from('orders')
        .update({
          ...baseOrderData,
          updated_at: new Date().toISOString(),
        })
        .eq('id', order_id)
        .select('id, order_number, created_at')
        .single()
      orderResult = attemptFallbackUpdate.data
      orderError = attemptFallbackUpdate.error
    }
  }

  // If not updating or if update didn't yield a record, insert a new order
  if (!orderResult) {
    // 1. Try inserting with delivery_notes if notes exist
    if (rawNotes) {
      const attemptWithNotes = await supabase
        .from('orders')
        .insert({
          ...baseOrderData,
          delivery_notes: rawNotes,
        })
        .select('id, order_number, created_at')
        .single()

      orderResult = attemptWithNotes.data
      orderError = attemptWithNotes.error
    }

    // 2. If no notes OR if insert failed due to delivery_notes not in schema cache, fallback to baseOrderData
    if (!rawNotes || (orderError && (orderError.message.includes('delivery_notes') || orderError.message.includes('schema cache')))) {
      if (orderError) {
        console.warn('Orders table missing delivery_notes column in schema cache. Retrying insert with notes in delivery_address...')
      }
      const attemptFallback = await supabase
        .from('orders')
        .insert(baseOrderData)
        .select('id, order_number, created_at')
        .single()

      orderResult = attemptFallback.data
      orderError = attemptFallback.error
    }
  }

  const order = orderResult
  const error = orderError

  if (error || !order) {
    console.error('Order creation/update error:', error)
    return NextResponse.json({ error: 'Error al procesar pedido. Intenta de nuevo.', sb_error: error?.message || 'Database insert/update failed' }, { status: 500 })
  }

  // If this is a pre-capture draft from Step 2, return immediately so the lead is saved in Supabase
  if (is_draft) {
    return NextResponse.json({
      success: true,
      order_id: order.id,
      order_number: order.order_number,
      is_draft: true,
    })
  }

  // --- MercadoPago Integration ---
  let mpInitPoint = null
  let mpErrorMessage = null
  if (anticipo > 0 && payment_preference !== 'spei') {
    try {
      const { MercadoPagoConfig, Preference } = require('mercadopago')
      // Initialize the MercadoPago client
      const client = new MercadoPagoConfig({ accessToken: process.env.MERCADOPAGO_ACCESS_TOKEN || '' })
      const preference = new Preference(client)
      
      // We enforce the calculated anticipo
      const result = await preference.create({
        body: {
          items: [
            {
              id: order.id,
              title: payment_preference === 'total' ? 'Pedido Completo - Distrito Pipa' : 'Anticipo de Orden - Distrito Pipa',
              quantity: 1,
              unit_price: anticipo,
              currency_id: 'MXN'
            }
          ],
          back_urls: {
            success: 'https://www.distritopipa.com/checkout/success',
            failure: 'https://www.distritopipa.com/checkout',
            pending: 'https://www.distritopipa.com/checkout/success'
          },
          auto_return: 'approved',
          external_reference: order.id,
        }
      })
      
      mpInitPoint = result.init_point
    } catch (mpError: any) {
      console.error('MercadoPago error:', mpError)
      mpErrorMessage = mpError.message || 'Error desconocido de MercadoPago'
      // We do not fail the order creation, just fallback to standard response
    }
  }

  if (mpInitPoint) {
    await supabase.from('orders').update({ payment_link: mpInitPoint }).eq('id', order.id)
  }

  // Automatically send Pre-Confirmation Email if they provided one
  if (customer_email) {
    const isSpei = payment_preference === 'spei'
    const isPickup = delivery_zone === 'pickup'
    const isPickupCash = isPickup && !isSpei && payment_preference !== 'total'
    const isFullPayment = payment_preference === 'total' || (isPickup && isSpei)
    const amountToPay = (isFullPayment ? total : (anticipo > 0 ? anticipo : 50)).toLocaleString('es-MX')
    const subject = isSpei 
      ? `Pedido ${order.order_number} registrado - Distrito Pipa`
      : isPickupCash
        ? `¡Apartado confirmado! Nos vemos pronto 🤝 - Pedido ${order.order_number}`
        : `Tu pedido está casi listo 🤝 - Pedido ${order.order_number}`
    
    let paymentButton = ''
    if (mpInitPoint) {
      paymentButton = `
        <div style="margin: 30px 0; text-align: center;">
          <a href="${mpInitPoint}" style="background-color: #009EE3; color: white; padding: 14px 24px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; font-size: 16px;">
            Pagar de forma segura con Mercado Pago
          </a>
        </div>
        <p style="text-align: center; font-size: 13px; color: #aaa; margin-bottom: 30px;">(Opcional: Si prefieres transferencia bancaria manual, usa los datos de abajo)</p>
      `
    }

    let copyBody = ''

    if (isSpei) {
      if (isPickup) {
        copyBody = `<p>Hemos registrado tu pedido con éxito.</p>
           <p>Para apartar tus piezas y tenerlas listas para tu visita, por favor realiza tu transferencia por el total de <strong>$${total.toLocaleString('es-MX')} MXN</strong> a la cuenta indicada abajo.</p>
           <p>Una vez hecha tu transferencia, solo escríbenos por WhatsApp para coordinar a qué hora pasas a recoger tus artículos. ¡Puro VIP!</p>`
      } else {
        copyBody = `<p>Hemos registrado tu pedido con éxito.</p>
           <p>Para apartar tus piezas y agendar la entrega de tu pedido, por favor realiza tu transferencia de anticipo de <strong>$50 MXN</strong> a la cuenta indicada abajo.</p>
           <p>El saldo restante de <strong>$${(total - 50).toLocaleString('es-MX')} MXN</strong> lo liquidas <strong>en efectivo</strong> al momento de recibir tus artículos.</p>
           <p><em>¿Ocupas cambio? (avísanos con tiempo si necesitas cambio de algún billete para el saldo en efectivo)</em></p>`
      }
    } else if (delivery_zone === 'pickup') {
      if (payment_preference === 'total') {
        copyBody = `<p>Para mandar tu pedido directo a producción por la vía rápida, necesitamos el pago total de <strong>$${amountToPay} MXN</strong>.</p>
           <p>Al liquidar todo de golpe, tu orden queda completamente cubierta. Una vez hecho el pago, solo escríbenos por WhatsApp para coordinar a qué hora pasas a recogerlo. ¡Puro VIP!</p>`
      } else {
        copyBody = `<p>Tus piezas ya están separadas para tu recolección.</p>
           <p>El total de <strong>$${total.toLocaleString('es-MX')} MXN</strong> lo liquidas <strong>en efectivo</strong> al momento de recoger tus artículos.</p>
           <p>📲 <strong>Ubicación exacta:</strong> Por seguridad y para estar listos a tu llegada, <strong>las coordenadas exactas te las compartiremos directamente por WhatsApp</strong> en cuanto afinemos tu hora de visita.</p>
           <p><em>¿Ocupas cambio? (avísanos con tiempo porfa si necesitas cambio de algún billete)</em></p>`
      }
    } else {
      if (payment_preference === 'total') {
        copyBody = `<p>Para confirmar tu pedido y mandarlo por la vía rápida, necesitamos el pago total de <strong>$${amountToPay} MXN</strong>.</p>
           <p>Al liquidar todo de golpe, te olvidas de pendientes al momento de la entrega y nosotros agilizamos el proceso. ¡Puro VIP!</p>`
      } else {
        copyBody = `<p>Para separar tus piezas y agendar la entrega, pedimos un anticipo de <strong>$${amountToPay} MXN</strong>. (Esto nos ayuda a asegurar que el trato es serio y apartar tu mercancía sin broncas).</p>
           <p>El saldo pendiente lo liquidas <strong>en efectivo</strong> al momento de recibir tus artículos. Si ya nos mandaste tu ubicación por WhatsApp, en breve armamos la ruta.</p>
           <p><em>¿Ocupas cambio? (avísanos con tiempo porfa si necesitas cambio de algún billete)</em></p>`
      }
    }

    let manualBankInfo = ''
    if (isSpei || paymentButton !== '') {
      const isTotalBank = isFullPayment
      manualBankInfo = `
      <div style="background-color: #1a1a1a; border: 1px solid #333; border-radius: 8px; padding: 20px; margin: 24px 0; color: #fff;">
        <h3 style="color: #27ae60; margin-top: 0; margin-bottom: 12px; font-size: 16px;">Datos para transferencia SPEI${isTotalBank ? ` (Total $${total.toLocaleString('es-MX')} MXN)` : ' (Anticipo $50 MXN)'}:</h3>
        <p style="margin: 6px 0; font-size: 14px;"><strong>Banco:</strong> ${BANK_CONFIG.bankName}</p>
        <p style="margin: 6px 0; font-size: 14px;"><strong>CLABE:</strong> <span style="font-family: monospace; font-size: 15px; color: #fff; background: #000; padding: 4px 8px; border-radius: 4px; border: 1px solid #444;">${BANK_CONFIG.formattedClabe}</span></p>
        <p style="margin: 6px 0; font-size: 14px;"><strong>A nombre de:</strong> ${BANK_CONFIG.recipient}</p>
        <p style="margin: 6px 0; font-size: 14px;"><strong>Concepto / Referencia:</strong> <strong style="color: #DC143C;">${order.order_number}</strong></p>
        <p style="margin: 6px 0; font-size: 14px;"><strong>Monto a transferir:</strong> $${(isTotalBank ? total : 50).toLocaleString('es-MX')} MXN</p>
        ${!isTotalBank ? `<p style="margin: 6px 0; font-size: 14px;"><strong>Resto en efectivo al recibir:</strong> $${(total - 50).toLocaleString('es-MX')} MXN</p>` : ''}
      </div>
      <p style="font-size: 13px; color: #888;">Una vez realizada tu transferencia, avísanos por WhatsApp para coordinar los detalles.</p>
      `
    } else if (isPickupCash) {
      manualBankInfo = `
      <p>¡Seguimos activos! Escríbenos por WhatsApp con tu número de pedido para afinar tu hora y pasarte las coordenadas exactas.</p>
      `
    } else {
      manualBankInfo = `
      <p>¡Seguimos activos! Escríbenos por WhatsApp para coordinar la entrega.</p>
      `
    }

    const orderSummaryHtml = renderOrderSummaryHtml({
      items: verifiedItems.map((item: any) => ({
        name: item.name,
        title: item.title,
        quantity: item.qty || item.quantity || 1,
        price: item.unit_price || item.price || 0,
        size: item.size,
        color: item.color,
        bundle_price: item.bundle_price,
        total_price: item.bundle_price ?? ((item.unit_price || item.price || 0) * (item.qty || item.quantity || 1))
      })),
      subtotal,
      deliveryFee: delivery_fee,
      total,
      anticipoPaid: 0 // In Pre-confirmation, nothing is paid yet
    })

    const content = `
      <p>¡Qué onda ${customer_name}! Gracias por armar tu pedido con Distrito Pipa.</p>
      ${copyBody}
      
      ${orderSummaryHtml}
      
      ${paymentButton}

      ${manualBankInfo}
    `
    const headerTitle = isSpei 
      ? 'Confirmación de Pedido' 
      : isPickupCash 
        ? 'Apartado de Pedido' 
        : (payment_preference === 'total' ? 'Confirmación de Pedido' : 'Instrucciones de Anticipo')
    const html = getBrandedEmailHtml(headerTitle, content)
    try {
      const emailResult: any = await sendEmail({ to: customer_email.trim(), subject, html })
      if (emailResult?.error) {
        console.error(`[Order ${order.order_number}] Pre-confirmation email failed to send to ${customer_email}:`, emailResult.error)
      } else {
        console.log(`[Order ${order.order_number}] Pre-confirmation email successfully sent to ${customer_email}`)
      }
    } catch (mailErr) {
      console.error(`[Order ${order.order_number}] Pre-confirmation email exception:`, mailErr)
    }
  }

  // Return everything the frontend needs to show the payment instructions
  return NextResponse.json({
    success: true,
    order_id: order.id,
    order_number: order.order_number,
    payment_preference,
    init_point: mpInitPoint, // The URL to redirect the user to
    mp_error: mpErrorMessage,
    summary: {
      subtotal,
      delivery_fee,
      total,
      anticipo,
      delivery_zone,
    },
    payment: {
      clabe: BANK_CONFIG.clabe,
      recipient: BANK_CONFIG.recipient,
      amount: anticipo,
      reference: order.order_number, // using branded order number
      instructions_es: `Transfiere $${anticipo} MXN a la CLABE indicada. Usa la referencia ${order.order_number} como concepto. Una vez confirmado el anticipo, te contactaremos por WhatsApp al ${customer_phone}.`,
    },
    customer_tier: customer?.current_tier_id || 'bronze',
    estimated_points: Math.floor(total), // points they'll earn on delivery
  })
}

// PATCH /api/orders
// Marks anticipo as paid → triggers WhatsApp contact flow
// Requires valid Mercado Pago verified payment OR Admin session
export async function PATCH(req: NextRequest) {
  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }

  const { order_id, payment_reference, gateway } = body
  if (!order_id) return NextResponse.json({ error: 'order_id required' }, { status: 400 })

  const isAdmin = await isValidAdminRequest(req)

  // Verify authorization: either Mercado Pago validated payment OR admin session
  if (gateway === 'mercadopago' && payment_reference && process.env.MERCADOPAGO_ACCESS_TOKEN) {
    try {
      const { MercadoPagoConfig, Payment } = require('mercadopago')
      const client = new MercadoPagoConfig({ accessToken: process.env.MERCADOPAGO_ACCESS_TOKEN })
      const payment = new Payment(client)
      const paymentInfo = await payment.get({ id: payment_reference })

      // Security check: Payment must be approved and match the order ID external_reference
      if (paymentInfo.status !== 'approved' || paymentInfo.external_reference !== order_id) {
        return NextResponse.json({ error: 'Pago no verificado o referencia no coincide' }, { status: 403 })
      }
    } catch (mpErr: any) {
      console.error('Error al verificar pago en MercadoPago:', mpErr)
      if (!isAdmin) {
        return NextResponse.json({ error: 'No se pudo verificar el pago' }, { status: 403 })
      }
    }
  } else if (!isAdmin) {
    return NextResponse.json({ error: 'No autorizado para confirmar pagos manualmente' }, { status: 401 })
  }

  const { error } = await supabase
    .from('orders')
    .update({
      anticipo_status: 'paid',
      anticipo_ref: payment_reference || 'admin_manual',
      status: 'confirmed',
      updated_at: new Date().toISOString(),
    })
    .eq('id', order_id)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ success: true })
}
