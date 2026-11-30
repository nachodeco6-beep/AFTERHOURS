/**
 * The single Durable Object that holds the ledgers (D17), and how the Worker talks to it.
 * Browser, IP and global limits live in one object so they are checked in one transaction.
 * Three ledgers in the same object and the same SQLite, each with its own tables: `texto` (/generate, as before W6),
 * `logo` (/logo, W6 step 9: its own attempts and a global cap in image calls) and `nombre` (/logo-nombre, step 12c: its own
 * attempts and a global cap in calls to /nombre). One never spends the other's attempts.
 *
 * A plain class with fetch(): extending DurableObject means importing `cloudflare:workers`,
 * which doesn't load in the Node tests. The Worker never holds the object open while it waits
 * for Gemini: it only asks to reserve and to settle.
 */
import { Ledger } from './limits.ts'
import type { LedgerStorage, Limits, Quota, Reservation, Settlement, Who } from './limits.ts'

export type LedgerName = 'texto' | 'logo' | 'nombre'

/** The table prefix of each ledger. The text one keeps the names it had before W6. */
const PREFIJO: Readonly<Record<LedgerName, string>> = { texto: '', logo: 'logo_', nombre: 'nombre_' }

type LimitsMessage = { ledger: LedgerName } & (
  | { op: 'peek'; who: Who; limits: Limits }
  | { op: 'reserve'; who: Who; limits: Limits }
  | { op: 'settle'; holdId: string; who: Who; result: { valid: boolean; calls: number }; limits: Limits }
)

export class LimitsDO {
  private readonly ledgers: Record<LedgerName, Ledger>

  /** The clock is for the tests; the runtime only passes the first two arguments. */
  constructor(state: { storage: LedgerStorage }, _env: unknown, clock: () => number = Date.now) {
    this.ledgers = {
      texto: new Ledger(state.storage, clock, PREFIJO.texto),
      logo: new Ledger(state.storage, clock, PREFIJO.logo),
      nombre: new Ledger(state.storage, clock, PREFIJO.nombre),
    }
  }

  async fetch(request: Request): Promise<Response> {
    const message = (await request.json()) as LimitsMessage
    if (!Object.hasOwn(this.ledgers, message.ledger)) return new Response('ledger desconocido', { status: 400 })
    const ledger = this.ledgers[message.ledger]
    switch (message.op) {
      case 'peek':
        return Response.json(ledger.peek(message.who, message.limits))
      case 'reserve':
        return Response.json(ledger.reserve(message.who, message.limits))
      case 'settle':
        return Response.json(ledger.settle(message.holdId, message.who, message.result, message.limits))
    }
  }
}

interface LimitsNamespace {
  idFromName(name: string): DurableObjectId
  get(id: DurableObjectId): { fetch(url: string, init: RequestInit): Promise<Response> }
}

/** Failures reach the caller as exceptions: without the ledger, Gemini is not called. */
export class LimitsClient {
  private readonly namespace: LimitsNamespace
  private readonly limits: Limits
  private readonly ledger: LedgerName

  constructor(namespace: LimitsNamespace, limits: Limits, ledger: LedgerName = 'texto') {
    this.namespace = namespace
    this.limits = limits
    this.ledger = ledger
  }

  private async post<T>(message: LimitsMessage): Promise<T> {
    const stub = this.namespace.get(this.namespace.idFromName('global'))
    const response = await stub.fetch('https://limits.internal/', { method: 'POST', body: JSON.stringify(message) })
    if (!response.ok) throw new Error(`LimitsDO respondió ${response.status}`)
    return (await response.json()) as T
  }

  peek(who: Who): Promise<Quota> {
    return this.post({ ledger: this.ledger, op: 'peek', who, limits: this.limits })
  }

  reserve(who: Who): Promise<Reservation> {
    return this.post({ ledger: this.ledger, op: 'reserve', who, limits: this.limits })
  }

  settle(holdId: string, who: Who, result: { valid: boolean; calls: number }): Promise<Settlement> {
    return this.post({ ledger: this.ledger, op: 'settle', holdId, who, result, limits: this.limits })
  }
}
