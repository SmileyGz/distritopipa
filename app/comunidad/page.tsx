import { Metadata } from 'next'
import { supabaseAdmin } from '@/lib/supabase'
import { getCommunityTiersByPhones, normalizePhone } from '@/lib/community-vip'
import ComunidadClient, { Post, Answer } from './ComunidadClient'

export const metadata: Metadata = {
  title: 'Comunidad · Distrito Pipa',
  description: 'Únete a la comunidad de Distrito Pipa. Resuelve tus dudas sobre bongs, pipas, envíos en Cancún y gana recompensas por participar.',
  alternates: {
    canonical: 'https://distritopipa.com/comunidad',
  },
}

export const revalidate = 60

export default async function ComunidadPage() {
  let initialPosts: Post[] = []

  try {
    const { data: rawPosts, error } = await supabaseAdmin
      .from('community_posts')
      .select('id, author_name, content, upvotes, parent_id, customer_id, created_at')
      .eq('status', 'approved')
      .order('created_at', { ascending: false })

    if (!error && rawPosts && rawPosts.length > 0) {
      const phones = rawPosts.map(p => p.customer_id || '').filter(Boolean)
      const tierMap = await getCommunityTiersByPhones(phones)

      // Separate top-level questions and answers
      const questions = rawPosts.filter(p => !p.parent_id)
      const answers = rawPosts.filter(p => p.parent_id)

      initialPosts = questions.map(q => {
        const postAnswers = answers
          .filter(a => a.parent_id === q.id)
          .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
          .map(a => ({
            id: a.id,
            author: {
              nickname: a.author_name,
              tier: tierMap.get(normalizePhone(a.customer_id)) || 'Nuevo',
            },
            content: a.content,
            upvotes: a.upvotes || 0
          } as Answer))

        return {
          id: q.id,
          author: {
            nickname: q.author_name,
            tier: tierMap.get(normalizePhone(q.customer_id)) || 'Nuevo',
          },
          content: q.content,
          upvotes: q.upvotes || 0,
          answers: postAnswers
        } as Post
      })
    }
  } catch (err) {
    console.error('Error fetching community posts', err)
  }

  return (
    <ComunidadClient initialPosts={initialPosts} />
  )
}
