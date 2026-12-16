import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DATE_REQUESTS_SETTING } from '../lib/dateRequests'
import DateRequestsToggle from './DateRequestsToggle'

describe('DateRequestsToggle', () => {
  it('is a checkbox card with the tip on Create listing', async () => {
    const onChange = vi.fn()
    render(<DateRequestsToggle checked onChange={onChange} />)
    const box = screen.getByRole('checkbox', { name: /Let guests suggest dates/ })
    expect(box).toBeChecked()
    expect(screen.getByText(DATE_REQUESTS_SETTING.hint)).toBeInTheDocument()
    expect(box).toHaveAccessibleDescription(DATE_REQUESTS_SETTING.tip)
    // The tip is behind an ⓘ outside the label: tapping it never ticks the box.
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'How date requests work' }))
    expect(onChange).not.toHaveBeenCalled()

    await user.click(box)
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('is a switch row with the tip on Edit listing', async () => {
    const onChange = vi.fn()
    render(<DateRequestsToggle variant="switch" checked={false} onChange={onChange} />)
    const toggle = screen.getByRole('switch', { name: 'Let guests suggest dates' })
    expect(toggle).not.toBeChecked()
    expect(toggle).toHaveAccessibleDescription(DATE_REQUESTS_SETTING.tip)
    expect(screen.getByRole('button', { name: 'How date requests work' })).toBeInTheDocument()
    expect(screen.getByText(DATE_REQUESTS_SETTING.hint)).toBeInTheDocument()

    await userEvent.setup().click(toggle)
    expect(onChange).toHaveBeenCalledWith(true)
  })
})
