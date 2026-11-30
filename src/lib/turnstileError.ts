/**
 * Why a Turnstile token couldn't be had. Its own file, with no DOM, so the pure logic (aiLogo.ts) and its tests can use it
 * without pulling in the widget (turnstile.ts, which needs `document`).
 */
export class TurnstileError extends Error {
  readonly reason: 'script' | 'challenge'
  constructor(reason: 'script' | 'challenge') {
    super(reason === 'script' ? 'No se pudo cargar Turnstile.' : 'El desafío de Turnstile falló.')
    this.reason = reason
  }
}
