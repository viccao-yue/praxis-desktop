/**
 * The error vocabulary of the instance control plane.
 *
 * Every refusal the front door makes carries one of a fixed set of codes, so a
 * deployment can be tested without reading messages: the code is the contract,
 * the message is a courtesy.
 */

/** HTTP status for each code. Anything unknown is a server fault. */
export const STATUS_OF = Object.freeze({
  'invalid-input': 400,
  'not-signed-in': 401,
  'role-forbidden': 403,
  'suspended': 403,
  'forbidden-endpoint': 403,
  // A session opened with a one-time password may only change the password until
  // it does; everything else is this, not a role problem.
  'password-change-required': 403,
  'not-found': 404,
  'method-not-allowed': 405,
  'otp-expired': 401,
  'self-action-forbidden': 409,
  'peer-action-forbidden': 409,
  'conflict': 409,
  'no-snapshot': 409,
})

/** A refusal the control plane makes on purpose. */
export class ControlError extends Error {
  /**
   * @param code - one of `STATUS_OF`'s keys.
   * @param message - human text; never a secret.
   * @param status - override, for the rare case where the status is the point.
   */
  constructor(code, message, status) {
    super(message ?? code)
    this.name = 'ControlError'
    this.code = code
    this.status = status ?? STATUS_OF[code] ?? 500
  }
}

/** Shorthand constructor. */
export const controlError = (code, message) => new ControlError(code, message)

/** Project any thrown value into `{ status, body }` for an HTTP answer. */
export function answerOf(error) {
  if (error instanceof ControlError) return { status: error.status, body: { error: error.code, message: error.message } }
  return { status: 500, body: { error: 'internal', message: String(error?.message ?? error) } }
}
