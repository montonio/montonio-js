import {
    ActionRequiredPayload,
    CheckoutOptions,
    ElementName,
    PaymentElementOptions,
    PaymentResult,
    ReturnUrlResponse,
    UpdatableCheckoutOptions,
} from './types';
import { PaymentElement } from '../PaymentElement/PaymentElement';
import { validateCheckoutOptions, validateUpdatableCheckoutOptions } from '../../utils';
import { Environment, EnvironmentOptions } from '../../services/Config/types';
import { FailedToFetchReturnUrlError, MontonioCheckoutNotInitializedError, MontonioUsageError } from '../../common';
import { ConfigService, HTTPService, LoggingService, MontonioLogger } from '../../services';

/**
 * The checkout of one session. Create it once per page, then mount its elements.
 */
export class MontonioCheckout {
    private readonly logger = new MontonioLogger('MontonioCheckout');
    private readonly options: CheckoutOptions;
    private readonly environment: EnvironmentOptions;
    private readonly elements: PaymentElement[] = [];
    private readonly completedPayments = new Set<string>();

    constructor(options: CheckoutOptions) {
        this.options = { ...options };
        this.environment = options?.environment || Environment.PRODUCTION;

        LoggingService.instance.initialize(this.environment, this.options.sessionUuid);

        this.logger.info('New checkout instance created', { options });

        validateCheckoutOptions(options);
    }

    /**
     * Create an element of the checkout. Put it on the page with its `mount()`.
     * @param name - 'payment' is the only element for now
     * @param options - `paymentMethod` says what the payment element shows: 'all' by default
     */
    public element(name: ElementName, options: PaymentElementOptions = {}): PaymentElement {
        const element = new PaymentElement(name, options, {
            options: this.options,
            environment: this.environment,
            paymentCompleted: (paymentIntentUuid) => this.handlePaymentCompleted(paymentIntentUuid),
            failed: (error) => this.handlePaymentError(error),
            actionRequired: (payload) => this.handleActionRequired(payload),
        });
        this.elements.push(element);

        return element;
    }

    /**
     * Change the language or the shopper's country. Mounted elements follow at once,
     * elements mounted later start with the new values.
     */
    public updateOptions(options: UpdatableCheckoutOptions): void {
        this.logger.info('Updating checkout options', { options });
        validateUpdatableCheckoutOptions(options);

        const changed: UpdatableCheckoutOptions = {};
        if (options.locale && options.locale !== this.options.locale) {
            changed.locale = this.options.locale = options.locale;
        }
        if (options.country && options.country !== this.options.country) {
            changed.country = this.options.country = options.country;
        }

        this.elements.forEach((element) => element.update(changed));
    }

    /**
     * Check that the shopper's choice is complete. Throws a ValidationError, and shows the shopper
     * what is missing, when it is not.
     * @param element - The element the shopper pays with. Needed only when several are mounted.
     */
    public validateOrReject(element?: PaymentElement): void {
        this.payingElement(element).validateOrReject();
    }

    /**
     * Submit the payment. Call this after creating the Order with the Montonio backend API.
     * A payment that finishes on this page calls onSuccess; one that needs a bank, a wallet's app
     * or the card's bank takes the whole window there, and the shopper returns to the order's returnUrl.
     * Errors go to onError.
     * @param element - The element the shopper pays with. Needed only when several are mounted.
     */
    public submitPayment(element?: PaymentElement): void {
        this.payingElement(element).submit();
    }

    /**
     * Take every element off the page
     */
    public destroy(): void {
        this.elements.forEach((element) => element.unmount());
    }

    private payingElement(element?: PaymentElement): PaymentElement {
        const mounted = this.elements.filter((candidate) => candidate.mounted);
        if (element) {
            if (!mounted.includes(element)) {
                throw new MontonioCheckoutNotInitializedError(
                    'This element is not mounted. Await its mount() before validating or submitting it.',
                );
            }

            return element;
        }
        if (mounted.length === 0) {
            throw new MontonioCheckoutNotInitializedError();
        }
        if (mounted.length > 1) {
            throw new MontonioUsageError(
                'Several payment elements are mounted. Pass the one the shopper pays with: validateOrReject(element) and submitPayment(element).',
            );
        }

        return mounted[0];
    }

    private async handlePaymentCompleted(paymentIntentUuid: string): Promise<void> {
        // Every element of an already paid session reports the same payment
        if (this.completedPayments.has(paymentIntentUuid)) {
            return;
        }
        this.completedPayments.add(paymentIntentUuid);

        let result: PaymentResult;
        try {
            result = await this.getPaymentResult(paymentIntentUuid);
        } catch (error) {
            this.completedPayments.delete(paymentIntentUuid);
            this.handlePaymentError(error as Error);

            return;
        }
        // Outside the try: an error thrown by the merchant's onSuccess must not reach onError for a paid order
        this.handlePaymentSuccess(result);
    }

    /**
     * After a payment has completed, fetch the return URL. Keep fetching until we
     * exhaust all the attempts
     */
    private async getPaymentResult(paymentIntentUuid: string): Promise<PaymentResult> {
        const baseUrl = ConfigService.instance.getConfig('stargateUrl', this.environment);
        const url = `${baseUrl}/api/payment-intents/${paymentIntentUuid}/return-url`;
        const MAX_ATTEMPTS = 10;
        const DELAY_BETWEEN_ATTEMPTS_IN_MS = 1000;
        let attempts = 0;

        while (attempts < MAX_ATTEMPTS) {
            try {
                attempts++;
                this.logger.info(`Fetching return URL from [${url}]`);
                const result = await HTTPService.instance.get<ReturnUrlResponse>(url);
                if (result?.merchantReturnUrl) {
                    return {
                        returnUrl: result.merchantReturnUrl,
                        orderToken: result.orderToken,
                        paymentStatus: result.paymentStatus,
                    };
                }
            } catch (error) {
                this.logger.error(`Error fetching return URL from [${url}]`, error);
            }

            if (attempts < MAX_ATTEMPTS) {
                await new Promise((resolve) => setTimeout(resolve, DELAY_BETWEEN_ATTEMPTS_IN_MS));
            }
        }

        throw new FailedToFetchReturnUrlError({ attempts });
    }

    private handlePaymentSuccess(result: PaymentResult): void {
        this.options.onSuccess(result);
        this.logger.info('Triggered onSuccess callback', { params: result });
    }

    private handlePaymentError(error: Error): void {
        this.options.onError(error);
        this.logger.info('Triggered onError callback', { error });
    }

    private handleActionRequired(payload: ActionRequiredPayload): void {
        if (this.options.onActionRequired) {
            this.options.onActionRequired(payload);
            this.logger.info('Triggered onActionRequired callback', { params: payload });
        }
    }
}
