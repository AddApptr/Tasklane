import { EventEmitter } from 'node:events';

export type AppEvent =
  | { type: 'issue.created'; projectId: string; issueId: string; actorId: string | null }
  | {
      type: 'issue.updated';
      projectId: string;
      issueId: string;
      actorId: string | null;
      changes: { field: string; old: string | null; new: string | null }[];
    }
  | { type: 'issue.deleted'; projectId: string; issueId: string; actorId: string | null }
  | { type: 'comment.created'; projectId: string; issueId: string; commentId: string; actorId: string | null }
  | { type: 'project.updated'; projectId: string }
  | { type: 'cycle.updated'; projectId: string; cycleId: string }
  | { type: 'claude.run'; projectId: string; issueId: string; runId: string; status: string }
  | { type: 'claude.event'; projectId: string; issueId: string; runId: string; kind: string; text: string }
  | { type: 'dev.updated'; projectId: string; issueId: string }
  | { type: 'notification'; userId: string };

class Bus extends EventEmitter {
  publish(e: AppEvent) {
    this.emit('event', e);
  }
  subscribe(fn: (e: AppEvent) => void) {
    this.on('event', fn);
    return () => this.off('event', fn);
  }
}

export const bus = new Bus();
bus.setMaxListeners(1000);
