import { describe, expect, it } from 'vitest'
import { listingEditorDraft, settingsDraft } from './unsavedDraft'

describe('settingsDraft', () => {
  it('is equal after typing then restoring the original', () => {
    const saved = settingsDraft({ fullName: 'Mei Ling', displayName: 'Mei', bio: '' })
    const edited = settingsDraft({ fullName: 'Mei Ling', displayName: 'Latte Queen', bio: '' })
    const restored = settingsDraft({ fullName: 'Mei Ling', displayName: 'Mei', bio: '' })
    expect(edited).not.toBe(saved)
    expect(restored).toBe(saved)
  })

  it('changes when the day-of number or share toggle changes', () => {
    const saved = settingsDraft({
      fullName: 'Mei Ling',
      displayName: 'Mei',
      bio: '',
      dayOfPhone: '',
      shareDayOfPhone: false,
    })
    expect(
      settingsDraft({
        fullName: 'Mei Ling',
        displayName: 'Mei',
        bio: '',
        dayOfPhone: '91234567',
        shareDayOfPhone: false,
      }),
    ).not.toBe(saved)
    expect(
      settingsDraft({
        fullName: 'Mei Ling',
        displayName: 'Mei',
        bio: '',
        dayOfPhone: '',
        shareDayOfPhone: true,
      }),
    ).not.toBe(saved)
  })
})

describe('listingEditorDraft', () => {
  it('changes when date requests are switched off, and treats missing as on', () => {
    const fields = { title: 'Latte art', photos: [] }
    expect(listingEditorDraft({ ...fields, acceptsDateRequests: false })).not.toBe(listingEditorDraft(fields))
    expect(listingEditorDraft({ ...fields, acceptsDateRequests: true })).toBe(listingEditorDraft(fields))
  })

  it('changes when a photo is removed', () => {
    const photos = [
      { id: 'a', remoteUrl: 'https://cdn.test/one.jpg', file: null },
      { id: 'b', remoteUrl: 'https://cdn.test/two.jpg', file: null },
    ]
    const fields = {
      title: 'Latte art',
      description: 'Pull a rosetta.',
      category: 'Food',
      price: '45',
      maxGuests: '4',
      durationMins: '90',
      groupPricing: true,
      area: 'Bedok',
      fullAddress: '12 Coffee Road',
      whatsProvided: ['Materials'],
      whatToBring: [],
      photos,
    }
    const saved = listingEditorDraft(fields)
    const removed = listingEditorDraft({ ...fields, photos: photos.slice(1) })
    expect(removed).not.toBe(saved)
  })

  it('changes when an add-on is added', () => {
    const fields = {
      title: 'Latte art',
      description: 'Pull a rosetta.',
      category: 'Food',
      price: '45',
      maxGuests: '4',
      durationMins: '90',
      groupPricing: true,
      area: 'Bedok',
      fullAddress: '12 Coffee Road',
      whatsProvided: ['Materials'],
      whatToBring: [],
      photos: [],
      addons: [],
    }
    const saved = listingEditorDraft(fields)
    const withAddon = listingEditorDraft({
      ...fields,
      addons: [{ id: null, name: 'Kit', description: '', price: '15', unit: 'person' }],
    })
    expect(withAddon).not.toBe(saved)
  })

  it('changes when How to find me or Bookings close changes', () => {
    const fields = {
      title: 'Latte art',
      description: 'Pull a rosetta.',
      category: 'Food',
      price: '45',
      maxGuests: '4',
      durationMins: '90',
      groupPricing: true,
      area: 'Bedok',
      fullAddress: '12 Coffee Road',
      arrivalInstructions: '',
      bookingCutoffHours: 3,
      whatsProvided: ['Materials'],
      whatToBring: [],
      photos: [],
    }
    const saved = listingEditorDraft(fields)
    expect(listingEditorDraft({ ...fields, arrivalInstructions: 'Lift B' })).not.toBe(saved)
    expect(listingEditorDraft({ ...fields, bookingCutoffHours: 24 })).not.toBe(saved)
  })
})
