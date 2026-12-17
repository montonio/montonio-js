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
import { ConfigService, HTTPService, MontonioLogger } from '../../services';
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
    private readonly logger = new MontonioLogger('PaymentElement');
    private valid = false;
    private ready = false;
    private mounting = false;
    /** Goes up with every mount and unmount, so a mount() that unmount() overtook can tell */
    private run = 0;
    private iframe: Iframe | null = null;

    /** @internal */
    constructor(
        private readonly name: ElementName,
        private readonly options: PaymentElementOptions,
        private readonly host: ElementHost,
    ) {}

    /** Whether the shopper's choice is complete: a filled card form, or a selected bank or wallet */
    public get isValid(): boolean {
        return this.valid;
    }

    /** Whether the element is on the page and ready for the shopper */
    public get mounted(): boolean {
        return this.ready;
    }

    /**
     * Put the element on the page. Resolves once the shopper can use it, or once the element is unmounted.
     * @param target - Where to put it. Can be a CSS selector or an HTMLElement.
     */
    public async mount(target: string | HTMLElement): Promise<void> {
        if (this.mounting || this.mounted) {
            throw new MontonioUsageError('This element is already mounted. Call unmount() before mounting it again.');
        }
        const mountElement = getElement(target);
        const { locale, country } = this.host.options;
        const run = ++this.run;
        const overtaken = (): boolean => run !== this.run;

        this.mounting = true;
        try {
            this.logger.info(`Mounting the ${this.name} element`, { options: this.options });
            const { url } = await this.fetchGatewayUrl({ locale, country });
            if (overtaken()) {
                return;
            }

            const iframe = new Iframe({ src: url, mountElement });
            this.iframe = iframe;
            iframe.mount();

            await iframe.messages.waitForMessage(MessageTypeEnum.CHECKOUT_PAYMENT_COMPONENT_READY).catch(() => {
                throw new ElementLoadTimeoutError(iframe.origin);
            });

            this.setUpListeners(iframe);
            this.mounting = false;
            this.ready = true;
            this.logger.info(`Mounted the ${this.name} element`);

            // The options may have changed while the element was loading
            this.update({
                locale: this.host.options.locale !== locale ? this.host.options.locale : undefined,
                country: this.host.options.country !== country ? this.host.options.country : undefined,
            });
        } catch (error) {
            if (overtaken()) {
                return;
            }
            this.logger.error(`Error mounting the ${this.name} element`, error);
            this.unmount();
            throw error;
        }
    }

    /**
     * Take the element off the page
     */
    public unmount(): void {
        this.run++;
        this.mounting = false;
        this.iframe?.unmount();
        this.iframe = null;
        this.ready = false;
        this.valid = false;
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
        if (!this.mounted || !this.iframe) {
            throw new MontonioCheckoutNotInitializedError();
        }

        this.iframe.messages.postMessage(message);
    }

    private async fetchGatewayUrl({ locale, country }: UpdatableCheckoutOptions): Promise<GatewayUrlResponse> {
        const { sessionUuid } = this.host.options;
        const baseUrl = ConfigService.instance.getConfig('stargateUrl', this.host.environment);
        const { paymentMethod = 'all' } = this.options;
        const query = new URLSearchParams({ element: this.name });
        if (paymentMethod !== 'all') {
            query.set('paymentMethod', paymentMethod);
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

    private setUpListeners(iframe: Iframe): void {
        const { messages } = iframe;

        // The iframe loads again after a failed redirect and after the browser's Back, with the options of its first load
        messages.subscribe(MessageTypeEnum.CHECKOUT_PAYMENT_COMPONENT_READY, () => this.update(this.host.options));

        messages.subscribe(MessageTypeEnum.CHECKOUT_PAYMENT_FORM_CHANGED, ({ payload }) => {
            this.valid = payload.isValid;
        });

        messages.subscribe(MessageTypeEnum.CHECKOUT_PAYMENT_COMPLETED, (message) => {
            this.logger.info('Checkout payment completed', { event: message });
            this.host.paymentCompleted(message.payload.paymentIntentUuid);
        });

        messages.subscribe(MessageTypeEnum.CHECKOUT_PAYMENT_FAILED, (message) => {
            this.logger.warn('Checkout payment failed', message);
            this.host.failed(new PaymentFailedError(message.payload));
        });

        messages.subscribe(MessageTypeEnum.CHECKOUT_VALIDATE_FIELDS_RESULT, (message) => {
            this.logger.info('Checkout validate fields result', { event: message });
            if (!message.payload.isValid) {
                this.host.failed(new ValidationError());
            }
        });

        messages.subscribe(MessageTypeEnum.CHECKOUT_ACTION_REQUIRED, ({ payload }) =>
            this.host.actionRequired(payload),
        );

        messages.subscribe(MessageTypeEnum.CHECKOUT_REDIRECT, ({ payload }) =>
            this.leave(iframe, { url: payload.redirectUrl }),
        );

        messages.subscribe(MessageTypeEnum.CHECKOUT_START_PAYMENT_AUTH, ({ payload: { paymentAuthData } }) =>
            this.leave(iframe, {
                url: paymentAuthData.redirectUrl,
                method: paymentAuthData.redirectMethod,
                fields: paymentAuthData.formData,
            }),
        );
    }

    /** The payment goes on in the whole window: a bank, a wallet's app, 3DS at the card's bank */
    private leave(iframe: Iframe, options: NavigateOptions): void {
        this.logger.info('Leaving the page to continue the payment', { url: options.url });
        navigate(options).catch((error: Error) => {
            if (this.iframe !== iframe) {
                return;
            }
            // The iframe still waits for the window to leave: only a fresh load lets the shopper pay again
            this.valid = false;
            iframe.reload();
            this.host.failed(error);
        });
    }
}
