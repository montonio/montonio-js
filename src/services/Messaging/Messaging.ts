import { MessageByType, Messages, MessageSubscription, MessageTypeEnum } from './types';
import { Iframe } from '../../components';
import { MontonioLogger } from '../Logging/Logging';

/**
 * Service for sending and receiving messages between iframes.
 * Each element has its own, so the subscriptions of two elements never mix.
 */
export class MessagingService {
    /**
     * Each message type has one handler function.
     */
    private readonly logger = new MontonioLogger('MessagingService');
    private subscriptions: Map<MessageTypeEnum, MessageSubscription> = new Map();
    private readonly messageHandler: (event: MessageEvent) => void;

    public constructor() {
        this.messageHandler = (event) => this.handleWindowMessage(event);
        window.addEventListener('message', this.messageHandler);
    }

    /**
     * Tear down this MessagingService: clear all subscriptions and remove
     * the global window message listener. Call this when the owning component
     * is being disposed to avoid leaking listeners across the page lifetime.
     */
    public destroy(): void {
        this.clearAllSubscriptions();
        window.removeEventListener('message', this.messageHandler);
    }

    /**
     * Subscribe to messages of a specific type from a specific source iframe.
     * @param messageType The message type to listen for.
     * @param handler Handler function to call when the message is received.
     * @param iframe Iframe object to listen to.
     * @returns Subscription ID that can be used to unsubscribe.
     */
    public subscribe<T extends MessageTypeEnum>(
        messageType: T,
        handler: (message: MessageByType<T>) => void,
        iframe: Iframe,
    ): void {
        if (this.subscriptions.has(messageType)) {
            throw new Error(`Subscription for '${messageType}' already exists`);
        }

        this.subscriptions.set(messageType, {
            handler: handler as (message: Messages) => void,
            sources: [iframe],
        });
    }

    /**
     * Wait for a specific message type from a specific source Iframe
     * @param messageType The message type to wait for
     * @param iframe Iframe object to listen to
     * @param timeout Timeout in milliseconds
     * @returns Promise that resolves when the message is received or rejects on timeout
     */
    public waitForMessage<T extends MessageTypeEnum>(
        messageType: T,
        iframe: Iframe,
        timeout = 30000,
    ): Promise<MessageByType<T>> {
        return new Promise((resolve, reject) => {
            // Timeout to remove subscription and reject promise
            const timeoutId = setTimeout(() => {
                this.removeIframeFromSubscription(messageType, iframe);
                reject(new Error(`Message ${messageType} timeout after ${timeout}ms`));
            }, timeout);

            /**
             * Add the temporary subscription which will be immediately cleared
             * by the handler function upon receiving the message
             */
            this.subscribe<T>(
                messageType,
                (message: MessageByType<T>) => {
                    clearTimeout(timeoutId);
                    this.removeIframeFromSubscription(messageType, iframe);
                    resolve(message);
                },
                iframe,
            );
        });
    }

    /**
     * Post a message to a specific iframe window
     */
    public postMessage(iframe: Iframe, messageData: Messages): void {
        iframe.getContentWindow().postMessage(messageData, iframe.origin);
    }

    /**
     * Remove an iframe from a subscription's sources
     */
    public removeIframeFromSubscription(messageType: MessageTypeEnum, iframe: Iframe): void {
        const subscription = this.subscriptions.get(messageType);
        if (!subscription) {
            return;
        }

        subscription.sources = subscription.sources.filter((source) => source !== iframe);

        // Delete the subscription if it has no sources left
        if (subscription.sources.length === 0) {
            this.subscriptions.delete(messageType);
        }
    }

    /**
     * Clear all subscriptions
     */
    private clearAllSubscriptions(): void {
        this.subscriptions.clear();
    }

    /**
     * Handle a window 'message' event: route it to any matching subscription
     * whose source iframe sent it.
     */
    private handleWindowMessage(event: MessageEvent): void {
        try {
            // Validate that the message is properly formatted to filter out noise
            if (!event.data || typeof event.data !== 'object' || !event.data.name) {
                return;
            }

            const message = event.data;

            // Find the matching subscriptions and call their handler
            this.subscriptions.forEach((subscription, key) => {
                // Check if message type matches
                if (key !== message.name) {
                    return;
                }

                // The message must come from the window of a subscribed iframe, while that window
                // still shows the page we put in it.
                // contentWindow is resolved lazily here — the iframe must be loaded
                // to have sent a message, so getContentWindow() is safe at this point.
                const sourceMatches = subscription.sources.some((source) => {
                    try {
                        return source.getContentWindow() === event.source && source.origin === event.origin;
                    } catch (error) {
                        this.logger.error('Failed to resolve contentWindow object for Iframe', error, { event });
                        return false;
                    }
                });
                if (!sourceMatches) {
                    return;
                }

                // Call the handler
                try {
                    subscription.handler(message);
                } catch (error) {
                    this.logger.error('Error in message handler', error);
                }
            });
        } catch (error) {
            this.logger.error('Error processing iframe message', error);
        }
    }
}
