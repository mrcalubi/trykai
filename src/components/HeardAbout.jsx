import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import Icon from './ui/Icon'

const ANSWERS = [
  { value: 'instagram', label: "TryKai's Instagram" },
  { value: 'tiktok', label: "TryKai's TikTok" },
  { value: 'google', label: 'Google' },
  { value: 'friend', label: 'A friend' },
  { value: 'host', label: 'The host' },
  { value: 'other', label: 'Other' },
]

/**
 * "How did you hear about us?" after paying (00074). One tap saves and it is
 * gone for good; closing it counts as asked. The database decides whether to
 * ask, so it never comes back on another booking or device.
 */
export default function HeardAbout({ bookingId }) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    supabase.rpc('should_ask_heard_about').then(({ data, error }) => {
      if (!cancelled) setOpen(!error && data === true)
    })
    return () => {
      cancelled = true
    }
  }, [bookingId])

  if (!open) return null

  async function answer(value) {
    setOpen(false)
    const { error } = await supabase.rpc('answer_heard_about', { p_booking_id: bookingId, p_answer: value })
    if (error) setOpen(true)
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
        {ANSWERS.map(({ value, label }) => (
          <button key={value} type="button" className="chip" onClick={() => answer(value)}>
            {label}
          </button>
        ))}
      </div>
    </section>
  )
}
