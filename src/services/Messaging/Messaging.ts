import { MessageByType, Messages, MessageTypeEnum } from './types';
import type { Iframe } from '../../components';
import { MontonioLogger } from '../Logging/Logging';

type MessageHandler = (message: Messages) => void;

/**
 * Sends messages to one iframe and hears only that iframe.
 */
export class MessagingService {
    private readonly logger = new MontonioLogger('MessagingService');
    private readonly handlers = new Map<MessageTypeEnum, MessageHandler>();
    private readonly stopWaiting = new Set<() => void>();
    private readonly onWindowMessage: (event: MessageEvent) => void;

    public constructor(private readonly iframe: Iframe) {
        this.onWindowMessage = (event) => this.handleWindowMessage(event);
        window.addEventListener('message', this.onWindowMessage);
    }

    public destroy(): void {
        this.stopWaiting.forEach((stop) => stop());
        this.handlers.clear();
        window.removeEventListener('message', this.onWindowMessage);
    }

    public subscribe<T extends MessageTypeEnum>(messageType: T, handler: (message: MessageByType<T>) => void): void {
        if (this.handlers.has(messageType)) {
            throw new Error(`Subscription for '${messageType}' already exists`);
        }

        this.handlers.set(messageType, handler as MessageHandler);
    }

    /**
     * Rejects when the message has not come in time, or when the service is destroyed first.
     */
    public waitForMessage<T extends MessageTypeEnum>(messageType: T, timeout = 30000): Promise<MessageByType<T>> {
        return new Promise((resolve, reject) => {
            const giveUp = (reason: string): void => {
                clearTimeout(timeoutId);
                this.stopWaiting.delete(stop);
                this.handlers.delete(messageType);
                reject(new Error(reason));
            };
            const stop = (): void => giveUp(`Stopped waiting for ${messageType}`);
            const timeoutId = setTimeout(() => giveUp(`Message ${messageType} timeout after ${timeout}ms`), timeout);
            this.stopWaiting.add(stop);

            this.subscribe<T>(messageType, (message) => {
                clearTimeout(timeoutId);
                this.stopWaiting.delete(stop);
                this.handlers.delete(messageType);
                resolve(message);
            });
        });
    }

    public postMessage(message: Messages): void {
        this.iframe.getContentWindow().postMessage(message, this.iframe.origin);
    }

    private handleWindowMessage(event: MessageEvent): void {
        const message = event.data;
        if (!message || typeof message !== 'object' || !message.name) {
            return;
        }

        const handler = this.handlers.get(message.name);
        if (!handler || !this.isFromIframe(event)) {
            return;
        }

        try {
            handler(message);
        } catch (error) {
            this.logger.error('Error in message handler', error);
        }
    }

    /** From the iframe's window, while that window still shows the page we put in it */
    private isFromIframe(event: MessageEvent): boolean {
        try {
            return this.iframe.getContentWindow() === event.source && this.iframe.origin === event.origin;
        } catch (error) {
            this.logger.error('Failed to resolve contentWindow object for Iframe', error, { event });

            return false;
        }
    }
}
