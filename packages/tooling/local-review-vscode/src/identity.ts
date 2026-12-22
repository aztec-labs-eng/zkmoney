import { ReviewThread } from './types';

export function isOwnAuthor(author: string, osUser: string): boolean {
    return !!author && author === osUser;
}

export function isOwnThread(thread: ReviewThread, osUser: string): boolean {
    return isOwnAuthor(thread.comments[0]?.author ?? '', osUser);
}
