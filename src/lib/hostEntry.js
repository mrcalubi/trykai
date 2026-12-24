/**
 * Where the signed-in "become a host" entry point should send someone, and
 * what to call it. Approved hosts skip verification and go to create listing;
 * once they have a live listing, what they need is more dates on it (New
 * listing is on the Hosting tab).
 */
export function hostEntry(verificationStatus, { userId = null, listingIds = [] } = {}) {
  if (verificationStatus === 'approved' && userId && listingIds.length > 0) {
    // One listing: straight into its Add dates form. More: pick on Hosting.
    const to =
      listingIds.length === 1
        ? `/u/${userId}?tab=hosting&add=${listingIds[0]}`
        : `/u/${userId}?tab=hosting#your-listings`
    return { label: 'Add dates', to }
  }
  if (verificationStatus === 'approved') {
    return { label: 'Host a session', to: '/create-listing' }
  }
  return { label: 'Become a host', to: '/verify-identity' }
}
