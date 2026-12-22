import { ApplyRequest, ReviewThread, ThreadStage } from './types';

export function stageOf(thread: ReviewThread): ThreadStage {
    return thread.stage ?? (thread.state === 'resolved' ? 'closed' : 'todo');
}

export function moveThread(thread: ReviewThread, stage: ThreadStage, request?: ApplyRequest): void {
    thread.stage = stage;
    if (stage === 'claude' && request) {
        thread.request = request;
    } else {
        delete thread.request;
    }
    delete thread.state;
    delete (thread as { disposition?: unknown }).disposition;
}

export const STAGE_LABEL: Record<ThreadStage, string> = {
    todo: 'To do',
    claude: 'With Claude',
    later: 'Later',
    closed: 'Closed',
};

export function stageTag(thread: ReviewThread): string {
    switch (stageOf(thread)) {
        case 'claude':
            return thread.request === 'apply-close' ? 'apply and close'
                : thread.request === 'apply' ? 'apply'
                : 'reply';
        case 'closed':
            return thread.applied ? 'applied' : 'discarded';
        default: {
            if (thread.applied) { return 'applied'; }
            const last = thread.comments[thread.comments.length - 1];
            return thread.comments.length > 1 && last?.author === 'claude'
                ? 'Claude replied'
                : 'new';
        }
    }
}
