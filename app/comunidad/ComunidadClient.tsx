'use client'
import { useState, useEffect } from 'react'

type UserProfile = { phone: string, nickname: string, tier?: string }
export type AuthorDisplay = { nickname: string, tier?: string }
export type Answer = { id: string, author: AuthorDisplay, content: string, upvotes: number }
export type Post = { id: string, author: AuthorDisplay, content: string, upvotes: number, answers: Answer[] }

export default function ComunidadClient({ initialPosts }: { initialPosts: Post[] }) {
  const [posts] = useState<Post[]>(initialPosts)
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null)
  
  // Login State
  const [inputPhone, setInputPhone] = useState('')
  const [inputNickname, setInputNickname] = useState('')
  const [needsNickname, setNeedsNickname] = useState(false)
  const [checkingPhone, setCheckingPhone] = useState(false)
  const [detectedTier, setDetectedTier] = useState<string>('Nuevo')
  
  // Post State
  const [newPostContent, setNewPostContent] = useState('')
  const [isPosting, setIsPosting] = useState(false)
  const [postError, setPostError] = useState('')
  const [postSuccess, setPostSuccess] = useState('')
  const [replyContent, setReplyContent] = useState<Record<string, string>>({})
  const [replySuccess, setReplySuccess] = useState<Record<string, string>>({})
  const [replyingId, setReplyingId] = useState<string | null>(null)

  useEffect(() => {
    // Load User Session and refresh their real VIP tier from Supabase
    const storedUser = localStorage.getItem('dp_community_user')
    if (storedUser) {
      try {
        const parsed: UserProfile = JSON.parse(storedUser)
        setUserProfile(parsed)
        if (parsed.phone) {
          fetch(`/api/community/posts?phone=${encodeURIComponent(parsed.phone)}`)
            .then(r => r.ok ? r.json() : null)
            .then(data => {
              if (data?.tier) {
                setUserProfile(prev => {
                  if (!prev) return prev
                  const updated = { ...prev, tier: data.tier }
                  localStorage.setItem('dp_community_user', JSON.stringify(updated))
                  return updated
                })
              }
            })
            .catch(() => {})
        }
      } catch {}
    }
  }, [])

  const handlePhoneCheck = async () => {
    const clean = inputPhone.trim()
    if (!clean || checkingPhone) return
    setCheckingPhone(true)

    let serverTier = 'Nuevo'
    let serverNickname: string | null = null
    try {
      const res = await fetch(`/api/community/posts?phone=${encodeURIComponent(clean)}`)
      if (res.ok) {
        const data = await res.json()
        if (data.tier) serverTier = data.tier
        if (data.nickname) serverNickname = data.nickname
      }
    } catch {}

    setDetectedTier(serverTier)
    const users = JSON.parse(localStorage.getItem('dp_community_users_dict') || '{}')
    const knownNickname = users[clean] || serverNickname

    if (knownNickname) {
      const profile: UserProfile = { phone: clean, nickname: knownNickname, tier: serverTier }
      users[clean] = knownNickname
      localStorage.setItem('dp_community_users_dict', JSON.stringify(users))
      setUserProfile(profile)
      localStorage.setItem('dp_community_user', JSON.stringify(profile))
    } else {
      setNeedsNickname(true)
    }
    setCheckingPhone(false)
  }

  const handleCreateProfile = () => {
    if (!inputNickname.trim()) return
    const profile: UserProfile = { phone: inputPhone.trim(), nickname: inputNickname.trim(), tier: detectedTier }
    const users = JSON.parse(localStorage.getItem('dp_community_users_dict') || '{}')
    users[profile.phone] = profile.nickname
    localStorage.setItem('dp_community_users_dict', JSON.stringify(users))
    setUserProfile(profile)
    localStorage.setItem('dp_community_user', JSON.stringify(profile))
  }

  const handleLogout = () => {
    setUserProfile(null)
    localStorage.removeItem('dp_community_user')
    setInputPhone('')
    setInputNickname('')
    setNeedsNickname(false)
    setDetectedTier('Nuevo')
  }

  const handlePost = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!userProfile || !newPostContent.trim() || isPosting) return
    setPostError('')
    setPostSuccess('')

    if (newPostContent.trim().length < 5) {
      setPostError('Tu duda debe tener al menos 5 caracteres.')
      return
    }

    setIsPosting(true)
    try {
      const res = await fetch('/api/community/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          author_name: userProfile.nickname,
          content: newPostContent.trim(),
          customer_id: userProfile.phone,
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setPostError(data.error || 'Hubo un problema publicando tu duda.')
        return
      }
      
      setNewPostContent('')
      setPostSuccess(data.message || '¡Recibido! Tu pregunta está en revisión y aparecerá en cuanto sea aprobada.')
    } catch (err) {
      console.error(err)
      setPostError('Error de conexión al publicar tu duda.')
    } finally {
      setIsPosting(false)
    }
  }

  const handleReply = async (postId: string) => {
    if (!userProfile) {
      alert("Inicia sesión arriba para responder.")
      return
    }
    const content = (replyContent[postId] || '').trim()
    if (!content || replyingId) return
    if (content.length < 5) {
      alert("Tu respuesta debe tener al menos 5 caracteres.")
      return
    }
    
    setReplyingId(postId)
    setReplySuccess(prev => ({ ...prev, [postId]: '' }))
    try {
      const res = await fetch('/api/community/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          author_name: userProfile.nickname,
          content,
          parent_id: postId,
          customer_id: userProfile.phone,
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        alert(data.error || 'Hubo un problema publicando tu respuesta.')
        return
      }
      
      setReplyContent({ ...replyContent, [postId]: '' })
      setReplySuccess(prev => ({
        ...prev,
        [postId]: data.message || '¡Recibido! Tu respuesta está en revisión y aparecerá en cuanto sea aprobada.',
      }))
    } catch (err) {
      console.error(err)
      alert("Hubo un problema publicando tu respuesta.")
    } finally {
      setReplyingId(null)
    }
  }

  return (
    <main className="barrio-page">
      <div className="barrio-container">
        {/* HEADER */}
        <header className="barrio-header">
          <h1>Comunidad</h1>
          <p>Sube de Nivel. Tira Paro. Resuelve Dudas.</p>
        </header>

        {/* POINTS BANNER */}
        <div className="points-banner">
          <span className="banner-icon">🔥</span>
          <div className="banner-text">
            <strong>¡Gana Puntos VIP!</strong>
            <p>Cada vez que respondes a una duda, sumas <strong className="highlight">$40 en progreso</strong> para subir de Nivel VIP. ¡Tu sabiduría te premia!</p>
          </div>
        </div>

        {/* AUTH SECTION */}
        {!userProfile ? (
          <section className="auth-section">
            <h3>Identifícate para participar</h3>
            <p className="auth-sub">Solo necesitas tu número de WhatsApp. Si ya has comprado antes, tu nivel VIP (Bronce, Plata, Oro) aparecerá automáticamente en tus posts.</p>
            {!needsNickname ? (
              <div className="auth-box">
                <input 
                  type="tel" 
                  placeholder="Tu número de WhatsApp (ej. 5512345678)" 
                  value={inputPhone} 
                  onChange={e => setInputPhone(e.target.value)} 
                  className="auth-input"
                />
                <button onClick={handlePhoneCheck} disabled={checkingPhone} className="btn-auth">
                  {checkingPhone ? 'Verificando...' : 'Continuar'}
                </button>
              </div>
            ) : (
              <div className="auth-box">
                <p style={{marginBottom: 10, fontSize: 13, color: '#DC143C'}}>¡Número nuevo! ¿Cómo quieres que te llamemos?</p>
                <input 
                  type="text" 
                  placeholder="Tu Apodo (Público)" 
                  value={inputNickname} 
                  onChange={e => setInputNickname(e.target.value)} 
                  className="auth-input"
                />
                <button onClick={handleCreateProfile} className="btn-auth">Crear Perfil</button>
              </div>
            )}
          </section>
        ) : (
          <div className="user-bar">
            <span>Conectado como <strong>@{userProfile.nickname}</strong> (Nivel: {userProfile.tier || 'Nuevo'})</span>
            <button onClick={handleLogout} className="btn-logout">Cambiar usuario</button>
          </div>
        )}

        {/* POSTING FORM */}
        {userProfile && (
          <section className="post-form-section">
            <form onSubmit={handlePost} className="glass-form">
              <div className="form-header">
                <span className="posting-as">Publicando como @{userProfile.nickname}</span>
                <TierBadge tier={userProfile.tier || 'Nuevo'} />
              </div>
              <textarea 
                placeholder="Escribe tu pregunta a la comunidad (mínimo 5 caracteres)..."
                value={newPostContent}
                onChange={(e) => {
                  setNewPostContent(e.target.value)
                  if (postError) setPostError('')
                  if (postSuccess) setPostSuccess('')
                }}
                className="premium-textarea"
              />
              {postError && (
                <p style={{ color: '#f87171', fontSize: 13, margin: '8px 0 0' }}>{postError}</p>
              )}
              {postSuccess && (
                <p style={{ color: '#4ade80', fontSize: 13, margin: '8px 0 0' }}>✅ {postSuccess}</p>
              )}
              <div className="form-footer">
                <button type="submit" disabled={newPostContent.trim().length < 5 || isPosting} className="btn-post-premium">
                  {isPosting ? 'Publicando...' : 'Publicar'}
                </button>
              </div>
            </form>
          </section>
        )}

        {/* MASONRY WALL OF POSTS */}
        <section className="wall-grid">
          {posts.map((q) => {
            const qTier = q.author.tier || 'Nuevo';
            return (
              <article key={q.id} className={`glass-card tier-border-${qTier.toLowerCase()}`}>
                <div className="card-header">
                  <span className="author-name">@{q.author.nickname}</span>
                  <TierBadge tier={qTier} />
                </div>
                <h2>{q.content}</h2>
                
                <div className="answers-container">
                  {q.answers.length === 0 ? (
                    <div className="empty-answers">
                       <p>Nadie ha respondido esto todavía. Sé el primero en tirar paro.</p>
                    </div>
                  ) : (
                    q.answers.map((ans) => {
                      const ansTier = ans.author.tier || 'Nuevo';
                      return (
                        <div key={ans.id} className="answer-glass">
                           <div className="answer-header">
                             <span className="answer-author">@{ans.author.nickname}</span>
                             <TierBadge tier={ansTier} small />
                           </div>
                           <p>{ans.content}</p>
                        </div>
                      )
                    })
                  )}
                </div>

                {/* Add Answer Input */}
                {userProfile && (
                  <>
                    <div className="add-reply">
                      <input 
                        type="text" 
                        placeholder="Escribe tu respuesta (mín. 5 caracteres)..." 
                        className="reply-input" 
                        value={replyContent[q.id] || ''}
                        onChange={e => {
                          setReplyContent({...replyContent, [q.id]: e.target.value})
                          if (replySuccess[q.id]) setReplySuccess(prev => ({ ...prev, [q.id]: '' }))
                        }}
                      />
                      <button
                        onClick={() => handleReply(q.id)}
                        disabled={replyingId === q.id || (replyContent[q.id] || '').trim().length < 5}
                        className="btn-reply"
                      >
                        {replyingId === q.id ? '...' : 'Responder'}
                      </button>
                    </div>
                    {replySuccess[q.id] && (
                      <p style={{ color: '#4ade80', fontSize: 12, marginTop: 8 }}>✅ {replySuccess[q.id]}</p>
                    )}
                  </>
                )}
              </article>
            )
          })}
        </section>
      </div>

      <style>{`
        .barrio-page { min-height: 100vh; background: radial-gradient(circle at top right, #1a0505, #000000 60%); padding: 60px 20px; color: #fff; font-family: var(--font-inter), sans-serif; }
        .barrio-container { max-width: 800px; margin: 0 auto; }
        
        .barrio-header { text-align: center; margin-bottom: 30px; }
        .barrio-header h1 { font-family: var(--font-bebas), sans-serif; font-size: 72px; color: #fff; line-height: 1; letter-spacing: 1px; text-shadow: 0 0 20px rgba(220, 20, 60, 0.4); margin-bottom: 10px; }
        .barrio-header p { font-size: 18px; color: #aaa; font-weight: 300; }

        .points-banner { background: linear-gradient(135deg, rgba(220, 20, 60, 0.2), rgba(0,0,0,0.5)); border: 1px solid rgba(220, 20, 60, 0.4); border-radius: 12px; padding: 24px 20px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; margin-bottom: 40px; text-align: center; }
        .banner-icon { font-size: 42px; }
        .banner-text strong { color: #fff; font-size: 18px; display: block; margin-bottom: 8px; }
        .banner-text p { color: #ccc; font-size: 14px; margin: 0; line-height: 1.4; }
        .banner-text .highlight { display: inline; color: #DC143C; font-size: 16px; text-transform: uppercase; margin: 0 4px; font-weight: 700; }

        /* AUTH SECTION */
        .auth-section { background: rgba(255,255,255,0.03); backdrop-filter: blur(10px); border: 1px solid rgba(255,255,255,0.1); border-radius: 16px; padding: 40px 24px; text-align: center; margin-bottom: 50px; box-shadow: 0 20px 40px rgba(0,0,0,0.5); }
        .auth-section h3 { font-size: 24px; margin-bottom: 12px; font-weight: 600; }
        .auth-sub { font-size: 15px; color: #888; margin-bottom: 24px; max-width: 500px; margin-inline: auto; line-height: 1.5; }
        .auth-box { display: flex; flex-direction: column; gap: 12px; max-width: 320px; margin: 0 auto; }
        .auth-input { padding: 14px 16px; background: rgba(0,0,0,0.5); border: 1px solid rgba(255,255,255,0.2); border-radius: 8px; color: #fff; font-size: 16px; text-align: center; outline: none; transition: border-color 0.3s; }
        .auth-input:focus { border-color: #DC143C; }
        .btn-auth { padding: 14px; background: #DC143C; color: #fff; border: none; border-radius: 8px; font-weight: 600; font-size: 16px; cursor: pointer; transition: background 0.3s, transform 0.2s; }
        .btn-auth:hover { background: #ff1a4b; transform: translateY(-2px); }
        
        .user-bar { display: flex; justify-content: space-between; align-items: center; background: rgba(255,255,255,0.05); padding: 16px 24px; border-radius: 12px; margin-bottom: 40px; border-left: 4px solid #DC143C; font-size: 14px; backdrop-filter: blur(5px); }
        .btn-logout { background: transparent; color: #aaa; border: 1px solid rgba(255,255,255,0.2); padding: 6px 12px; border-radius: 6px; cursor: pointer; transition: all 0.2s; }
        .btn-logout:hover { background: rgba(255,255,255,0.1); color: #fff; }

        /* POST FORM */
        .glass-form { background: rgba(20,20,20,0.6); backdrop-filter: blur(12px); border: 1px solid rgba(255,255,255,0.08); border-radius: 16px; padding: 24px; margin-bottom: 50px; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
        .form-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 16px; }
        .posting-as { font-size: 14px; color: #aaa; }
        .premium-textarea { width: 100%; min-height: 100px; background: transparent; border: none; font-family: var(--font-inter), sans-serif; font-size: 18px; color: #fff; resize: vertical; outline: none; font-weight: 400; line-height: 1.5; }
        .premium-textarea::placeholder { color: #555; }
        .form-footer { display: flex; justify-content: flex-end; margin-top: 16px; }
        .btn-post-premium { background: linear-gradient(135deg, #DC143C, #8b0000); color: #fff; border: none; border-radius: 30px; padding: 12px 32px; font-weight: 600; font-size: 16px; cursor: pointer; transition: transform 0.2s, box-shadow 0.2s; box-shadow: 0 4px 15px rgba(220, 20, 60, 0.4); }
        .btn-post-premium:hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 6px 20px rgba(220, 20, 60, 0.6); }
        .btn-post-premium:disabled { opacity: 0.5; cursor: not-allowed; box-shadow: none; transform: none; }

        /* WALL GRID */
        .wall-grid { display: flex; flex-direction: column; gap: 32px; }
        .glass-card { background: rgba(255,255,255,0.03); backdrop-filter: blur(10px); border: 1px solid rgba(255,255,255,0.1); border-radius: 16px; padding: 24px; position: relative; transition: transform 0.3s, box-shadow 0.3s; }
        .glass-card:hover { transform: translateY(-4px); box-shadow: 0 12px 40px rgba(0,0,0,0.6); }
        
        /* Tier Borders for Cards */
        .tier-border-oro { border-top: 2px solid #ffd700; box-shadow: 0 -4px 20px rgba(255, 215, 0, 0.1); }
        .tier-border-plata { border-top: 2px solid #e0e0e0; }
        .tier-border-bronce { border-top: 2px solid #cd7f32; }

        .card-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
        .author-name { font-weight: 700; font-size: 16px; color: #DC143C; letter-spacing: 0.5px; }
        .glass-card h2 { font-family: var(--font-bebas), sans-serif; font-size: 32px; line-height: 1.2; color: #fff; margin-bottom: 24px; letter-spacing: 0.5px; text-shadow: 0 2px 4px rgba(0,0,0,0.5); }

        /* ANSWERS */
        .answers-container { display: flex; flex-direction: column; gap: 16px; border-top: 1px solid rgba(255,255,255,0.1); padding-top: 24px; }
        .answer-glass { background: rgba(0,0,0,0.3); border-radius: 12px; padding: 16px; border: 1px solid rgba(255,255,255,0.05); }
        .answer-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
        .answer-author { font-size: 13px; color: #aaa; font-weight: 600; }
        .answer-glass p { margin: 0; line-height: 1.5; font-size: 15px; color: #ddd; }
        
        .empty-answers { text-align: center; padding: 20px; color: #666; font-style: italic; font-size: 14px; }
        
        .add-reply { display: flex; gap: 12px; margin-top: 24px; }
        .reply-input { flex: 1; background: rgba(0,0,0,0.5); border: 1px solid rgba(255,255,255,0.2); padding: 12px 16px; border-radius: 30px; font-size: 14px; color: #fff; outline: none; transition: border-color 0.3s; }
        .reply-input:focus { border-color: #DC143C; }
        .btn-reply { background: rgba(255,255,255,0.1); color: #fff; border: 1px solid rgba(255,255,255,0.2); border-radius: 30px; padding: 0 20px; cursor: pointer; font-size: 14px; font-weight: 600; transition: all 0.2s; }
        .btn-reply:hover { background: #fff; color: #000; }

        /* PREMIUM BADGES */
        .premium-badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 20px; font-size: 12px; font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2); backdrop-filter: blur(4px); }
        .premium-badge.small { padding: 2px 8px; font-size: 10px; gap: 4px; }
        
        .premium-badge.oro { background: linear-gradient(135deg, rgba(255,215,0,0.2), rgba(218,165,32,0.1)); border-color: rgba(255,215,0,0.5); color: #ffd700; box-shadow: 0 0 10px rgba(255,215,0,0.2); }
        .premium-badge.plata { background: linear-gradient(135deg, rgba(224,224,224,0.2), rgba(153,153,153,0.1)); border-color: rgba(224,224,224,0.5); color: #e0e0e0; }
        .premium-badge.bronce { background: linear-gradient(135deg, rgba(205,127,50,0.2), rgba(139,69,19,0.1)); border-color: rgba(205,127,50,0.5); color: #cd7f32; }
        .premium-badge.nuevo { background: rgba(255,255,255,0.05); color: #aaa; border-style: dashed; }
      `}</style>
    </main>
  )
}

function TierBadge({ tier, small = false }: { tier: string, small?: boolean }) {
  const t = tier.toLowerCase()
  const icon = tier === 'Oro' ? '👑' : tier === 'Plata' ? '🥈' : tier === 'Bronce' ? '🥉' : '👋'
  return (
    <div className={`premium-badge ${t} ${small ? 'small' : ''}`}>
      <span className="badge-icon">{icon}</span>
      <span className="badge-text">{tier.toUpperCase()}</span>
    </div>
  )
}
