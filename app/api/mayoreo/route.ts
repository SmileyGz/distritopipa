import { NextRequest, NextResponse } from 'next/server'
import { sendEmail } from '@/lib/email'
import { getBrandedEmailHtml } from '@/lib/email-templates'

type MayoreoBody = {
  name?: string
  store?: string
  phone?: string
  amount?: string
  inquiry?: string
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function buildWhatsAppUrl(phone: string, name: string): string {
  const digits = phone.replace(/\D/g, '')
  const waDigits = digits.length === 10 ? `52${digits}` : digits
  const msg = encodeURIComponent(
    `¡Hola ${name}! Recibimos tu solicitud de mayoreo en Distrito Pipa Cancún. ¿En qué te podemos ayudar?`
  )
  return `https://wa.me/${waDigits}?text=${msg}`
}

export async function POST(req: NextRequest) {
  let body: MayoreoBody
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 })
  }

  const name = (body.name || '').trim()
  const store = (body.store || '').trim()
  const phone = (body.phone || '').trim()
  const amount = (body.amount || '1 a 2 Docenas').trim()
  const inquiry = (body.inquiry || '').trim()

  if (!name || !phone) {
    return NextResponse.json(
      { error: 'Nombre y teléfono de WhatsApp son obligatorios.' },
      { status: 400 }
    )
  }

  const phoneDigits = phone.replace(/\D/g, '')
  if (phoneDigits.length < 10) {
    return NextResponse.json(
      { error: 'Ingresa un número de WhatsApp válido (al menos 10 dígitos).' },
      { status: 400 }
    )
  }

  const safeName = escapeHtml(name)
  const safeStore = store ? escapeHtml(store) : 'No especificado'
  const safePhone = escapeHtml(phone)
  const safeAmount = escapeHtml(amount)
  const safeInquiry = inquiry ? escapeHtml(inquiry).replace(/\n/g, '<br/>') : 'Sin comentarios adicionales'
  const waUrl = buildWhatsAppUrl(phone, name)
  const timestamp = new Date().toLocaleString('es-MX', {
    timeZone: 'America/Cancun',
    dateStyle: 'medium',
    timeStyle: 'short',
  })

  const contentHtml = `
    <p>Llegó una nueva solicitud de cotización desde <strong>distritopipa.com/mayoreo</strong>.</p>

    <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #1E1E1E; border: 1px solid #383838; border-radius: 8px; margin: 20px 0;">
      <tr>
        <td style="padding: 14px 18px; border-bottom: 1px solid #2E2E2E; color: #999999; font-size: 13px; width: 38%;">Nombre</td>
        <td style="padding: 14px 18px; border-bottom: 1px solid #2E2E2E; color: #FFFFFF; font-size: 14px; font-weight: 600;">${safeName}</td>
      </tr>
      <tr>
        <td style="padding: 14px 18px; border-bottom: 1px solid #2E2E2E; color: #999999; font-size: 13px;">Negocio</td>
        <td style="padding: 14px 18px; border-bottom: 1px solid #2E2E2E; color: #FFFFFF; font-size: 14px;">${safeStore}</td>
      </tr>
      <tr>
        <td style="padding: 14px 18px; border-bottom: 1px solid #2E2E2E; color: #999999; font-size: 13px;">WhatsApp</td>
        <td style="padding: 14px 18px; border-bottom: 1px solid #2E2E2E; color: #FFFFFF; font-size: 14px;">${safePhone}</td>
      </tr>
      <tr>
        <td style="padding: 14px 18px; border-bottom: 1px solid #2E2E2E; color: #999999; font-size: 13px;">Volumen inicial</td>
        <td style="padding: 14px 18px; border-bottom: 1px solid #2E2E2E; color: #4ADE80; font-size: 14px; font-weight: 600;">${safeAmount}</td>
      </tr>
      <tr>
        <td style="padding: 14px 18px; border-bottom: 1px solid #2E2E2E; color: #999999; font-size: 13px;">Mensaje / Dudas</td>
        <td style="padding: 14px 18px; border-bottom: 1px solid #2E2E2E; color: #E0E0E0; font-size: 14px;">${safeInquiry}</td>
      </tr>
      <tr>
        <td style="padding: 14px 18px; color: #999999; font-size: 13px;">Recibido</td>
        <td style="padding: 14px 18px; color: #AAAAAA; font-size: 13px;">${escapeHtml(timestamp)} (Cancún)</td>
      </tr>
    </table>

    <table border="0" cellspacing="0" cellpadding="0" style="margin: 24px 0 8px 0;">
      <tr>
        <td align="center" style="border-radius: 8px; background-color: #25D366;">
          <a href="${waUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; padding: 14px 24px; font-size: 14px; font-weight: 700; color: #111111; text-decoration: none;">
            Responder por WhatsApp
          </a>
        </td>
      </tr>
    </table>
  `

  const subject = `Nueva solicitud de Mayoreo — ${store ? `${store} (${name})` : name}`
  const html = getBrandedEmailHtml('Nueva Cotización de Mayoreo', contentHtml)
  const recipient = process.env.ADMIN_NOTIFICATION_EMAIL || 'smileygonla@gmail.com'

  const emailResult = await sendEmail({
    to: recipient,
    subject,
    html,
  })

  if (emailResult?.error) {
    console.error('[Mayoreo] Failed to send inquiry email:', emailResult.error)
    return NextResponse.json(
      { error: 'No se pudo enviar la solicitud en este momento. Intenta de nuevo.' },
      { status: 500 }
    )
  }

  return NextResponse.json({ success: true })
}
