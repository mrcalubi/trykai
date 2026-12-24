import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { SocialGlyph } from './profile/ProfileBits'
import Icon from './ui/Icon'

const ANSWERS = [
  { value: 'instagram', label: 'Our Instagram', icon: <SocialGlyph kind="instagram" size={22} /> },
  { value: 'tiktok', label: 'Our TikTok', icon: <SocialGlyph kind="tiktok" size={22} /> },
  { value: 'google', label: 'Google', icon: <Icon name="search" size={22} /> },
  { value: 'friend', label: 'A friend', icon: <Icon name="users" size={22} /> },
  { value: 'host', label: 'The host', icon: <Icon name="user" size={22} /> },
  { value: 'other', label: 'Other', icon: <Icon name="sparkle" size={22} /> },
]

/**
 * "How did you hear about us?" after paying (00074). One tap saves and says
 * thanks; closing it counts as asked. The database decides whether to ask, so
 * it never comes back on another booking or device.
 */
export default function HeardAbout({ bookingId }) {
  const [state, setState] = useState('hidden')

  useEffect(() => {
    let cancelled = false
    supabase.rpc('should_ask_heard_about').then(({ data, error }) => {
      if (!cancelled && !error && data === true) setState('asking')
    })
    return () => {
      cancelled = true
    }
  }, [bookingId])

  if (state === 'hidden') return null

  async function answer(value) {
    setState(value ? 'thanked' : 'hidden')
    const { error } = await supabase.rpc('answer_heard_about', { p_booking_id: bookingId, p_answer: value })
    if (error) setState('asking')
  }

  if (state === 'thanked') {
    return (
      <p className="heard-about heard-about--thanks" role="status">
        Thank you, that really helps us.
      </p>
    )
  }

  return (
    <section className="heard-about" aria-label="How did you hear about us?">
      <div className="heard-about__head">
        <h2 className="heard-about__title">How did you hear about us?</h2>
        <button type="button" className="heard-about__close" aria-label="Close this question" onClick={() => answer(null)}>
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="heard-about__answers">
        {ANSWERS.map(({ value, label, icon }) => (
          <button key={value} type="button" className="heard-about__answer" onClick={() => answer(value)}>
            <span className="heard-about__icon">{icon}</span>
            {label}
          </button>
        ))}
      </div>
    </section>
  )
}
