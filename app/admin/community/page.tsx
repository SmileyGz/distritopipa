'use client'
import { useState, useEffect, useMemo } from 'react'
import { adminFetch } from '@/hooks/useAdmin'

type UserProfile = { phone: string, nickname: string }
type Answer = { id: string, author: UserProfile, content: string, upvotes: number, status?: string, block_reason?: string }
type Post = { id: string, author: UserProfile, content: string, upvotes: number, status?: string, block_reason?: string, answers: Answer[] }

export default function AdminCommunityPage() {
  const [posts, setPosts] = useState<Post[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<'all' | 'pending'>('all')
  const [toast, setToast] = useState<string|null>(null)

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(null), 3000)
  }

  const fetchPosts = async () => {
    setLoading(true)
    try {
      const res = await adminFetch('/api/admin/community')
      const json = await res.json()
      const rawPosts = res.ok && Array.isArray(json.posts) ? json.posts : []

      const questions = rawPosts.filter((p: any) => !p.parent_id)
      const answers = rawPosts.filter((p: any) => p.parent_id)

      const formattedPosts = questions.map((q: any) => {
        const postAnswers = answers
          .filter((a: any) => a.parent_id === q.id)
          .sort((a: any, b: any) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
          .map((a: any) => ({
            id: a.id,
            author: { phone: a.customer_id || '', nickname: a.author_name },
            content: a.content,
            upvotes: a.upvotes || 0,
            status: a.status,
            block_reason: a.block_reason,
          }))

        return {
          id: q.id,
          author: { phone: q.customer_id || '', nickname: q.author_name },
          content: q.content,
          upvotes: q.upvotes || 0,
          status: q.status,
          block_reason: q.block_reason,
          answers: postAnswers,
        }
      })
      setPosts(formattedPosts)
    } catch (err) {
      console.error('Error cargando posts admin:', err)
    }
    setLoading(false)
  }

  useEffect(() => {
    fetchPosts()
  }, [])

  const pendingCount = useMemo(() => {
    let count = 0
    for (const p of posts) {
      if (p.status === 'pending') count++
      for (const a of p.answers) {
        if (a.status === 'pending') count++
      }
    }
    return count
  }, [posts])

  const filteredPosts = useMemo(() => {
    if (filter === 'all') return posts
    return posts.filter(p => p.status === 'pending' || p.answers.some(a => a.status === 'pending'))
  }, [posts, filter])

  async function deleteItem(id: string, label: string) {
    if (!confirm(`¿Eliminar permanentemente esta ${label}?`)) return
    const res = await adminFetch(`/api/admin/community?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (res.ok) {
      showToast(`🗑️ ${label === 'pregunta' ? 'Post eliminado' : 'Respuesta eliminada'}`)
      fetchPosts()
    } else {
      showToast('❌ Error al eliminar')
    }
  }

  async function setItemStatus(id: string, nextStatus: 'approved' | 'blocked') {
    const res = await adminFetch('/api/admin/community', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, status: nextStatus }),
    })
    if (res.ok) {
      showToast(nextStatus === 'approved' ? '✅ Aprobado y publicado' : '🚫 Ocultado')
      fetchPosts()
    } else {
      showToast('❌ Error al actualizar estado')
    }
  }

  if (loading) return <div className="p-8 text-white">Cargando comunidad...</div>

  return (
    <div className="admin-community-page">
      {toast && <div className="toast-notification">{toast}</div>}
      
      <header className="page-header">
        <div>
          <h1>Moderación de la Comunidad</h1>
          <p>Las preguntas y respuestas nuevas requieren aprobación antes de aparecer públicamente.</p>
        </div>
        <div className="filter-tabs">
          <button
            className={`filter-btn ${filter === 'all' ? 'active' : ''}`}
            onClick={() => setFilter('all')}
          >
            Todos ({posts.length})
          </button>
          <button
            className={`filter-btn ${filter === 'pending' ? 'active' : ''}`}
            onClick={() => setFilter('pending')}
          >
            Pendientes ({pendingCount})
          </button>
        </div>
      </header>

      <div className="posts-list">
        {filteredPosts.length === 0 ? (
          <p className="text-gray-400">
            {filter === 'pending' ? 'No hay publicaciones pendientes por aprobar.' : 'No hay posts en la comunidad.'}
          </p>
        ) : (
          filteredPosts.map(post => (
            <div key={post.id} className={`admin-post-card ${post.status === 'pending' ? 'is-pending' : ''}`}>
              <div className="post-header">
                <span className="post-author">
                  @{post.author.nickname} {post.author.phone ? `(${post.author.phone})` : ''}
                  {post.status === 'pending' && <span className="status-tag pending">PENDIENTE</span>}
                  {post.status === 'blocked' && <span className="status-tag blocked">OCULTO</span>}
                  {post.status === 'approved' && <span className="status-tag approved">APROBADO</span>}
                </span>
                <div style={{ display: 'flex', gap: '8px' }}>
                  {post.status !== 'approved' && (
                    <button onClick={() => setItemStatus(post.id, 'approved')} className="btn-approve">Aprobar</button>
                  )}
                  {post.status !== 'blocked' && (
                    <button onClick={() => setItemStatus(post.id, 'blocked')} className="btn-status">Ocultar</button>
                  )}
                  <button onClick={() => deleteItem(post.id, 'pregunta')} className="btn-delete">Eliminar Post</button>
                </div>
              </div>
              <h3 className="post-content">{post.content}</h3>
              
              <div className="admin-answers">
                <h4>Respuestas ({post.answers.length})</h4>
                {post.answers.length === 0 ? (
                  <p style={{ color: '#555', fontSize: 13, margin: 0 }}>Sin respuestas todavía.</p>
                ) : (
                  post.answers.map(ans => (
                    <div key={ans.id} className={`admin-answer-item ${ans.status === 'pending' ? 'ans-pending' : ''}`}>
                      <div className="ans-meta">
                        <span className="ans-author">@{ans.author.nickname}</span>
                        {ans.status === 'pending' && <span className="status-tag pending">PENDIENTE</span>}
                        {ans.status === 'blocked' && <span className="status-tag blocked">OCULTO</span>}
                        {ans.status === 'approved' && <span className="status-tag approved">APROBADO</span>}
                      </div>
                      <p>{ans.content}</p>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        {ans.status !== 'approved' && (
                          <button onClick={() => setItemStatus(ans.id, 'approved')} className="btn-approve-small">Aprobar</button>
                        )}
                        {ans.status !== 'blocked' && (
                          <button onClick={() => setItemStatus(ans.id, 'blocked')} className="btn-delete-small">Ocultar</button>
                        )}
                        <button onClick={() => deleteItem(ans.id, 'respuesta')} className="btn-delete-small">Borrar</button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          ))
        )}
      </div>

      <style>{`
        .admin-community-page { padding: 40px; color: #fff; max-width: 900px; margin: 0 auto; }
        .page-header { margin-bottom: 30px; border-bottom: 1px solid #333; padding-bottom: 20px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; }
        .page-header h1 { font-size: 28px; font-weight: bold; margin-bottom: 8px; color: #DC143C; }
        .page-header p { color: #888; font-size: 14px; margin: 0; }
        
        .filter-tabs { display: flex; gap: 8px; }
        .filter-btn { background: #161616; color: #aaa; border: 1px solid #333; padding: 8px 14px; border-radius: 6px; font-size: 13px; font-weight: 600; cursor: pointer; }
        .filter-btn.active { background: #DC143C; border-color: #DC143C; color: #fff; }

        .toast-notification { position: fixed; bottom: 20px; right: 20px; background: #fff; color: #000; padding: 12px 24px; border-radius: 8px; font-weight: bold; box-shadow: 0 4px 12px rgba(0,0,0,0.5); z-index: 50; }
        
        .posts-list { display: flex; flex-direction: column; gap: 20px; }
        .admin-post-card { background: #111; border: 1px solid #333; border-radius: 8px; padding: 20px; }
        .admin-post-card.is-pending { border-color: #f59e0b; }
        .post-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; gap: 12px; flex-wrap: wrap; }
        .post-author { color: #aaa; font-weight: 500; font-size: 13px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        
        .status-tag { font-size: 10px; padding: 2px 7px; border-radius: 4px; font-weight: 700; letter-spacing: 0.5px; }
        .status-tag.pending { background: rgba(245, 158, 11, 0.2); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.4); }
        .status-tag.blocked { background: #7f1d1d; color: #fca5a5; }
        .status-tag.approved { background: rgba(34, 197, 94, 0.15); color: #4ade80; }

        .post-content { font-size: 18px; margin-bottom: 20px; font-weight: 600; line-height: 1.4; }
        
        .admin-answers { background: #000; padding: 16px; border-radius: 6px; border: 1px dashed #333; }
        .admin-answers h4 { font-size: 12px; text-transform: uppercase; color: #666; margin-bottom: 12px; letter-spacing: 1px; }
        .admin-answer-item { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; padding: 10px; border-radius: 6px; border-bottom: 1px solid #222; flex-wrap: wrap; }
        .admin-answer-item.ans-pending { border: 1px solid rgba(245, 158, 11, 0.45); background: rgba(245, 158, 11, 0.05); }
        .admin-answer-item:last-child { margin-bottom: 0; }
        .ans-meta { display: flex; align-items: center; gap: 6px; min-width: 150px; }
        .ans-author { font-weight: bold; color: #888; font-size: 13px; }
        .admin-answer-item p { flex: 1; font-size: 14px; color: #ccc; margin: 0; min-width: 200px; }
        
        .btn-approve { background: #16a34a; color: #fff; border: 1px solid #16a34a; padding: 6px 12px; border-radius: 4px; font-size: 12px; font-weight: 600; cursor: pointer; }
        .btn-approve:hover { background: #15803d; }
        .btn-approve-small { background: #16a34a; color: #fff; border: none; padding: 4px 10px; border-radius: 4px; font-size: 11px; font-weight: 600; cursor: pointer; }

        .btn-status { background: transparent; color: #aaa; border: 1px solid #444; padding: 6px 12px; border-radius: 4px; font-size: 12px; cursor: pointer; transition: all 0.2s; }
        .btn-status:hover { border-color: #fff; color: #fff; }

        .btn-delete { background: transparent; color: #DC143C; border: 1px solid #DC143C; padding: 6px 12px; border-radius: 4px; font-size: 12px; cursor: pointer; transition: all 0.2s; }
        .btn-delete:hover { background: #DC143C; color: #fff; }
        
        .btn-delete-small { background: transparent; color: #888; border: none; font-size: 12px; text-decoration: underline; cursor: pointer; }
        .btn-delete-small:hover { color: #DC143C; }
      `}</style>
    </div>
  )
}
