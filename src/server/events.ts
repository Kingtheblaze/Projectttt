import type { Response } from 'express';

export interface RealtimeEvent {
  type:
    | 'connected'
    | 'lead:allocated'
    | 'lead:pending'
    | 'quota:reset'
    | 'provider:updated'
    | 'notification:updated'
    | 'payment:updated';
  payload: Record<string, unknown>;
  timestamp: string;
}

class SseEventHub {
  private clients = new Set<Response>();

  addClient(res: Response): void {
    this.clients.add(res);
  }

  removeClient(res: Response): void {
    this.clients.delete(res);
  }

  getClientCount(): number {
    return this.clients.size;
  }

  broadcast(type: RealtimeEvent['type'], payload: Record<string, unknown>): void {
    const event: RealtimeEvent = {
      type,
      payload,
      timestamp: new Date().toISOString(),
    };
    const serialized = `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) {
      try {
        client.write(serialized);
      } catch {
        this.clients.delete(client);
      }
    }
  }
}

export const eventHub = new SseEventHub();
