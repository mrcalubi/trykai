// The automatic welcome in a new booking's conversation (00076).

type RpcClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>
}

/**
 * Adds the host's welcome (or TryKai's) once per booking. Runs after the
 * booking is confirmed and never throws, so it can't undo a paid booking.
 */
export async function postWelcomeMessage(admin: RpcClient, bookingId: string): Promise<boolean> {
  try {
    const { data, error } = await admin.rpc('post_welcome_message', { p_booking_id: bookingId })
    if (error) throw new Error(error.message ?? 'failed')
    return data === true
  } catch (err) {
    console.error('welcome message failed', err instanceof Error ? err.message : err)
    return false
  }
}
