import { Iframe } from '../Iframe/Iframe';
import {
    ActionRequiredPayload,
    CheckoutOptions,
    ElementName,
    GatewayUrlResponse,
    PaymentElementOptions,
    UpdatableCheckoutOptions,
} from '../MontonioCheckout/types';
import { EnvironmentOptions } from '../../services/Config/types';
import { Messages, MessageTypeEnum } from '../../services/Messaging';
import { ConfigService, HTTPService, MessagingService, MontonioLogger } from '../../services';
import { getElement, navigate } from '../../utils';
import type { NavigateOptions } from '../../utils/Navigate/Navigate';
import {
    ElementLoadTimeoutError,
    MontonioApiError,
    MontonioCheckoutNotInitializedError,
    MontonioUsageError,
    PaymentFailedError,
    ValidationError,
} from '../../common';

/** What an element needs from the checkout it belongs to */
export interface ElementHost {
    /** The checkout's current options: `locale` and `country` change with updateOptions() */
    readonly options: CheckoutOptions;
    readonly environment: EnvironmentOptions;
    paymentCompleted(paymentIntentUuid: string): void;
    failed(error: Error): void;
    actionRequired(payload: ActionRequiredPayload): void;
}

/**
 * One piece of the checkout in an iframe on the merchant's page. Created with `checkout.element()`.
 */
export class PaymentElement {
    /** Whether the shopper's choice is complete: a filled card form, or a selected bank or wallet */
    public isValid: boolean = false;
    /** Whether the element is on the page and ready for the shopper */
    public mounted: boolean = false;

    private readonly logger = new MontonioLogger('PaymentElement');
    private mounting = false;
    private iframe: Iframe | null = null;
    private messagingService: MessagingService | null = null;

    /** @internal */
    constructor(
        private readonly name: ElementName,
        private readonly options: PaymentElementOptions,
        private readonly host: ElementHost,
    ) {}

    /**
     * Put the element on the page. Resolves once the shopper can use it.
     * @param target - Where to put it. Can be a CSS selector or an HTMLElement.
     */
    public async mount(target: string | HTMLElement): Promise<void> {
        if (this.mounting || this.mounted) {
            throw new MontonioUsageError('This element is already mounted. Call unmount() before mounting it again.');
        }
        const mountElement = getElement(target);
        const { locale, country } = this.host.options;

        this.mounting = true;
        try {
            this.logger.info(`Mounting the ${this.name} element`, { options: this.options });
            const { url } = await this.fetchGatewayUrl({ locale, country });

            const messagingService = new MessagingService();
            const iframe = new Iframe({ src: url, mountElement });
            this.messagingService = messagingService;
            this.iframe = iframe;
            iframe.mount();

            await messagingService
                .waitForMessage(MessageTypeEnum.CHECKOUT_PAYMENT_COMPONENT_READY, iframe)
                .catch(() => {
                    throw new ElementLoadTimeoutError(iframe.origin);
                });

            this.setUpListeners(iframe, messagingService);
            this.mounted = true;
            this.logger.info(`Mounted the ${this.name} element`);

            // The options may have changed while the element was loading
            this.update({
                locale: this.host.options.locale !== locale ? this.host.options.locale : undefined,
                country: this.host.options.country !== country ? this.host.options.country : undefined,
            });
        } catch (error) {
            this.logger.error(`Error mounting the ${this.name} element`, error);
            this.unmount();
            throw error;
        } finally {
            this.mounting = false;
        }
    }

    /**
     * Take the element off the page
     */
    public unmount(): void {
        this.iframe?.unmount();
        this.iframe = null;
        this.messagingService?.destroy();
        this.messagingService = null;
        this.mounted = false;
        this.isValid = false;
    }

    /** @internal */
    public update({ locale, country }: UpdatableCheckoutOptions): void {
        if (!this.mounted) {
            return;
        }
        if (locale) {
            this.post({ name: MessageTypeEnum.CHECKOUT_CHANGE_LOCALE, payload: { locale } });
        }
        if (country) {
            this.post({ name: MessageTypeEnum.CHECKOUT_CHANGE_COUNTRY, payload: { country } });
        }
    }

    /** @internal */
    public validateOrReject(): void {
        if (this.isValid) {
            return;
        }

        // Trigger validation in the iframe to show errors to the user
        this.post({ name: MessageTypeEnum.CHECKOUT_VALIDATE_FIELDS });

        throw new ValidationError();
    }

    /** @internal */
    public submit(): void {
        this.post({ name: MessageTypeEnum.CHECKOUT_SUBMIT_PAYMENT });
    }

    private post(message: Messages): void {
        if (!this.mounted || !this.iframe || !this.messagingService) {
            throw new MontonioCheckoutNotInitializedError();
        }

        this.messagingService.postMessage(this.iframe, message);
    }

    private async fetchGatewayUrl({ locale, country }: UpdatableCheckoutOptions): Promise<GatewayUrlResponse> {
        const { sessionUuid } = this.host.options;
        const baseUrl = ConfigService.instance.getConfig('stargateUrl', this.host.environment);
        const query = new URLSearchParams({ element: this.name });
        if (this.options.paymentMethod) {
            query.set('paymentMethod', this.options.paymentMethod);
        }
        if (locale) {
            query.set('preferredLocale', locale);
        }
        if (country) {
            query.set('preferredCountry', country);
        }
        const url = `${baseUrl}/api/sessions/${sessionUuid}/gateway-url?${query}`;

        this.logger.info(`Fetching iframe URL from [${url}]`);
        try {
            return await HTTPService.instance.get<GatewayUrlResponse>(url);
        } catch (error) {
            if (error instanceof MontonioApiError && error.status === 404) {
                throw new MontonioApiError(
                    404,
                    `no checkout session ${sessionUuid} in the '${this.host.environment}' environment`,
                    "Create the session on your server with that environment's API keys, or pass the `environment` the session was created in.",
                );
            }
            throw error;
        }
    }

    private setUpListeners(iframe: Iframe, messagingService: MessagingService): void {
        messagingService.subscribe(
            MessageTypeEnum.CHECKOUT_PAYMENT_FORM_CHANGED,
            ({ payload }) => {
                this.isValid = payload.isValid;
            },
            iframe,
        );

        messagingService.subscribe(
            MessageTypeEnum.CHECKOUT_PAYMENT_COMPLETED,
            (message) => {
                this.logger.info('Checkout payment completed', { event: message });
                this.host.paymentCompleted(message.payload.paymentIntentUuid);
            },
            iframe,
        );

        messagingService.subscribe(
            MessageTypeEnum.CHECKOUT_PAYMENT_FAILED,
            (message) => {
                this.logger.warn('Checkout payment failed', message);

                // Send the error back to the iframe to be displayed above the payment form
                messagingService.postMessage(iframe, {
                    name: MessageTypeEnum.CHECKOUT_SEND_PAYMENT_FAILED_DATA,
                    payload: message.payload,
                });

                this.host.failed(new PaymentFailedError(message.payload));
            },
            iframe,
        );

        messagingService.subscribe(
            MessageTypeEnum.CHECKOUT_VALIDATE_FIELDS_RESULT,
            (message) => {
                this.logger.info('Checkout validate fields result', { event: message });
                if (!message.payload.isValid) {
                    this.host.failed(new ValidationError());
                }
            },
            iframe,
        );

        messagingService.subscribe(
            MessageTypeEnum.CHECKOUT_ACTION_REQUIRED,
            ({ payload }) => this.host.actionRequired(payload),
            iframe,
        );

        messagingService.subscribe(
            MessageTypeEnum.CHECKOUT_REDIRECT,
            ({ payload }) => this.leave({ url: payload.redirectUrl }),
            iframe,
        );

        messagingService.subscribe(
            MessageTypeEnum.CHECKOUT_START_PAYMENT_AUTH,
            ({ payload: { paymentAuthData } }) =>
                this.leave({
                    url: paymentAuthData.redirectUrl,
                    method: paymentAuthData.redirectMethod,
                    fields: paymentAuthData.formData,
                }),
            iframe,
        );
    }

    /** The payment goes on in the whole window: a bank, a wallet's app, 3DS at the card's bank */
    private leave(options: NavigateOptions): void {
        this.logger.info('Leaving the page to continue the payment', { url: options.url });
        navigate(options).catch((error: Error) => this.host.failed(error));
    }
}
