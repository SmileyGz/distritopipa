// app/api/community/posts/route.ts
// ─────────────────────────────────────────────────────────────
// POST /api/community/posts
// Handles community Q&A submissions.
// Runs blocklist check server-side (client never sees the list).
// Auto-approves clean posts. Blocks bad ones silently.
// ─────────────────────────────────────────────────────────────

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { supabaseAdmin } from '@/lib/supabase'
import { getCommunityTiersByPhones, normalizePhone } from '@/lib/community-vip'

// Rate limiting: max 5 posts per IP per hour (simple in-memory, upgrade to KV for prod)
const rateLimitMap = new Map<string, { count: number; resetAt: number }>()

function checkRateLimit(ip: string): boolean {
  const now = Date.now()
  const entry = rateLimitMap.get(ip)
  if (!entry || entry.resetAt < now) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + 60 * 60 * 1000 })
    return true
  }
  if (entry.count >= 5) return false
  entry.count++
  return true
}

export async function POST(req: NextRequest) {
  const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'unknown'

  if (!checkRateLimit(ip)) {
    return NextResponse.json(
      { error: 'Demasiadas publicaciones. Intenta más tarde.' },
      { status: 429 }
    )
  }

  let body: {
    author_name: string
    content: string
    category?: string
    parent_id?: string
    customer_id?: string
  }

  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 })
  }

  const { author_name, content, category = 'general', parent_id, customer_id } = body

  const cleanAuthor = (author_name || '').trim()
  const cleanContent = (content || '').trim()
  const cleanCustomerPhone = normalizePhone(customer_id) || (customer_id || '').trim() || null

  if (!cleanAuthor || cleanAuthor.length > 50) {
    return NextResponse.json({ error: 'Nombre inválido (máximo 50 caracteres).' }, { status: 400 })
  }
  if (!cleanContent || cleanContent.length < 5 || cleanContent.length > 1000) {
    return NextResponse.json({ error: 'El mensaje debe tener entre 5 y 1000 caracteres.' }, { status: 400 })
  }

  // Server-side blocklist check via Postgres function (fail-open if RPC is unavailable)
  let moderation: any = null
  try {
    const { data, error: modError } = await supabaseAdmin
      .rpc('check_post_content', { post_text: cleanContent })
      .single()

    if (modError) {
      console.warn('Moderation RPC skipped/error:', modError.message)
    } else {
      moderation = data
    }
  } catch (err) {
    console.warn('Moderation RPC exception:', err)
  }

  const isBlocked = moderation?.blocked === true
  const status = isBlocked ? 'blocked' : 'approved'

  const corePayload = {
    author_name: cleanAuthor,
    content: cleanContent,
    parent_id: parent_id || null,
    customer_id: cleanCustomerPhone,
    status,
  }

  const extendedPayload = {
    ...corePayload,
    category,
    block_reason: isBlocked ? `Blocked word: ${moderation?.matched_word}` : null,
  }

  // Attempt insert with extended columns first, then fall back to core schema
  // if `category` or `block_reason` columns do not exist in the live table.
  let { data: post, error } = await supabaseAdmin
    .from('community_posts')
    .insert(extendedPayload)
    .select('id, status, created_at')
    .single()

  if (
    error &&
    (error.message?.includes('category') ||
      error.message?.includes('block_reason') ||
      error.message?.includes('schema cache') ||
      error.code === '42703' ||
      error.code === 'PGRST204')
  ) {
    console.warn('community_posts missing optional columns, retrying core insert:', error.message)
    const fallbackRes = await supabaseAdmin
      .from('community_posts')
      .insert(corePayload)
      .select('id, status, created_at')
      .single()

    post = fallbackRes.data
    error = fallbackRes.error
  }

  if (error || !post) {
    console.error('Post insert error:', error)
    return NextResponse.json({ error: 'Error al publicar. Intenta de nuevo.' }, { status: 500 })
  }

  if (status === 'approved') {
    try {
      revalidatePath('/comunidad')
      revalidatePath('/')
    } catch {}
  }

  let authorTier = 'Nuevo'
  if (cleanCustomerPhone) {
    const tiers = await getCommunityTiersByPhones([cleanCustomerPhone])
    authorTier = tiers.get(normalizePhone(cleanCustomerPhone)) || 'Nuevo'
  }

  return NextResponse.json({
    success: true,
    post_id: post.id,
    tier: authorTier,
    message: '¡Publicado! Tu mensaje ya está visible en la comunidad.',
  })
}

// GET /api/community/posts?phone=... OR ?limit=20&offset=0&parent_id=...
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const phone = searchParams.get('phone')

  // Lookup VIP tier (and previous nickname) for a user's WhatsApp phone
  if (phone) {
    const digits = normalizePhone(phone)
    if (digits.length < 10) {
      return NextResponse.json({ tier: 'Nuevo', nickname: null })
    }

    const tiers = await getCommunityTiersByPhones([digits])
    const tier = tiers.get(digits) || 'Nuevo'

    let nickname: string | null = null
    try {
      const { data: prevPost } = await supabaseAdmin
        .from('community_posts')
        .select('author_name')
        .eq('customer_id', digits)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()

      if (prevPost?.author_name) nickname = prevPost.author_name
    } catch {}

    return NextResponse.json({ tier, nickname })
  }

  const limit = Math.min(parseInt(searchParams.get('limit') || '20'), 50)
  const offset = parseInt(searchParams.get('offset') || '0')
  const parent_id = searchParams.get('parent_id')

  let query = supabaseAdmin
    .from('community_posts')
    .select('id, author_name, content, upvotes, created_at, parent_id')
    .eq('status', 'approved')
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1)

  if (parent_id) query = query.eq('parent_id', parent_id)
  else query = query.is('parent_id', null)

  const { data, error } = await query

  if (error) {
    return NextResponse.json({ error: 'Error al cargar.' }, { status: 500 })
  }

  return NextResponse.json({ posts: data })
}
