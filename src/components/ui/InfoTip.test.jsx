import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import InfoTip from './InfoTip'

function renderTip() {
  render(
    <div>
      <p>Outside</p>
      <InfoTip label="How this works" id="tip-1">
        Guests can book until 3 hours before.
      </InfoTip>
    </div>,
  )
  return {
    button: screen.getByRole('button', { name: 'How this works' }),
    root: document.querySelector('.info-tip'),
  }
}

describe('InfoTip', () => {
  it('is an ⓘ button described by its tip, which stays in the page', () => {
    const { button } = renderTip()
    expect(button).toHaveAccessibleDescription('Guests can book until 3 hours before.')
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveAttribute('id', 'tip-1')
    expect(button).toHaveAttribute('aria-expanded', 'false')
  })

  it('pins open on a tap and closes on a second tap', async () => {
    const user = userEvent.setup()
    const { button, root } = renderTip()
    await user.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(root).toHaveClass('info-tip--open')
    await user.click(button)
    expect(root).not.toHaveClass('info-tip--open')
  })

  it('closes on a tap outside', async () => {
    const user = userEvent.setup()
    const { button, root } = renderTip()
    await user.click(button)
    await user.click(screen.getByText('Outside'))
    expect(root).not.toHaveClass('info-tip--open')
  })

  it('hides on Escape until the pointer leaves', async () => {
    const user = userEvent.setup()
    const { button, root } = renderTip()
    await user.click(button)
    await user.keyboard('{Escape}')
    expect(root).not.toHaveClass('info-tip--open')
    expect(root).toHaveClass('info-tip--dismissed')
    fireEvent.pointerLeave(root)
    expect(root).not.toHaveClass('info-tip--dismissed')
  })

  it('reveals on hover with a mouse and on keyboard focus', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../../index.css'), 'utf8')
    expect(css).toMatch(
      /@media \(hover: hover\) \{[\s\S]*?\.info-tip:hover \.info-tip__bubble \{\s*visibility: visible;/,
    )
    expect(css).toMatch(/\.info-tip__button:focus-visible \+ \.info-tip__bubble,\s*\.info-tip--open \.info-tip__bubble \{\s*visibility: visible;/)
    const bubble = css.slice(css.indexOf('\n.info-tip__bubble {'))
    expect(bubble.slice(0, bubble.indexOf('}'))).toMatch(/visibility: hidden;/)
  })
})
