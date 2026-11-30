import { PaymentFailedMessageData } from '../../services/Messaging';

export enum ErrorEnum {
    MONTONIO_CHECKOUT_NOT_INITIALIZED = 'MONTONIO_CHECKOUT_NOT_INITIALIZED',
    VALIDATION_ERROR = 'VALIDATION_ERROR',
    CHECKOUT_OPTIONS_VALIDATION_ERROR = 'CHECKOUT_OPTIONS_VALIDATION_ERROR',
    PAYMENT_FAILED = 'PAYMENT_FAILED',
    FAILED_TO_FETCH_RETURN_URL = 'FAILED_TO_FETCH_RETURN_URL',
    USAGE_ERROR = 'USAGE_ERROR',
    API_ERROR = 'API_ERROR',
    ELEMENT_LOAD_TIMEOUT = 'ELEMENT_LOAD_TIMEOUT',
    REDIRECT_FAILED = 'REDIRECT_FAILED',
}

export class MontonioCheckoutNotInitializedError extends Error {
    constructor(
        message: string = "No payment element is mounted. Create one with checkout.element('payment') and await its mount() first.",
    ) {
        super(message);
        this.name = ErrorEnum.MONTONIO_CHECKOUT_NOT_INITIALIZED;
    }
}

export class ValidationError extends Error {
    displayedInPaymentComponent: boolean = true;

    constructor(message: string = 'Validation failed. Check payment details and try again.') {
        super(message);
        this.name = ErrorEnum.VALIDATION_ERROR;
    }
}

export class PaymentFailedError extends Error {
    paymentFailedMessageData: PaymentFailedMessageData;
    displayedInPaymentComponent: boolean = true;

    constructor(paymentFailedMessageData: PaymentFailedMessageData) {
        const original = paymentFailedMessageData.originalPaymentMethodResult as { message?: unknown } | undefined;
        const detail = typeof original?.message === 'string' ? ` — ${original.message}` : '';
        super(`Payment failed: ${paymentFailedMessageData.errorCode}${detail}`);
        this.name = ErrorEnum.PAYMENT_FAILED;
        this.paymentFailedMessageData = paymentFailedMessageData;
    }
}

export class FailedToFetchReturnUrlError extends Error {
    constructor({ attempts }: { attempts: number }) {
        super(
            `Payment was successful but we failed to fetch the return-url from our servers after ${attempts} retries. 
            The customer should not try again! We will inform you about the payment being paid via webhook.`,
        );
        this.name = ErrorEnum.FAILED_TO_FETCH_RETURN_URL;
    }
}

export class CheckoutOptionsValidationError extends Error {
    constructor(errors: string[]) {
        const errorList = errors.map((error, index) => `  ${index + 1}. ${error}`).join('\n');
        super(`Invalid CheckoutOptions provided:\n${errorList}\n\nPlease fix these validation errors and try again.`);
        this.name = ErrorEnum.CHECKOUT_OPTIONS_VALIDATION_ERROR;
    }
}

/** The SDK was called in a way that cannot work. The message says what to change. */
export class MontonioUsageError extends Error {
    constructor(message: string) {
        super(message);
        this.name = ErrorEnum.USAGE_ERROR;
    }
}

const API_ERROR_FIXES: Record<string, string> = {
    ELEMENT_NOT_AVAILABLE:
        "This store can embed only card payments for now. Mount element('payment', { paymentMethod: 'cardPayments' }), or ask Montonio to enable the unified checkout for the store.",
};

/** Montonio's API refused a request. `detail` is the API's own reason; the message adds the fix when we know it. */
export class MontonioApiError extends Error {
    status: number;
    detail: string;

    constructor(status: number, detail: string, fix: string | undefined = API_ERROR_FIXES[detail]) {
        super(`Montonio API answered ${status}: ${detail}.${fix ? ` ${fix}` : ''}`);
        this.name = ErrorEnum.API_ERROR;
        this.status = status;
        this.detail = detail;
    }
}

export class ElementLoadTimeoutError extends Error {
    constructor(origin: string) {
        super(
            `The payment element did not load within 30 seconds. If your page sets a Content-Security-Policy, allow ${origin} in frame-src; otherwise check the browser's network tab for the blocked or failed request.`,
        );
        this.name = ErrorEnum.ELEMENT_LOAD_TIMEOUT;
    }
}

/** The shopper was sent to another page to pay and is still, or again, on this one. Let them try again. */
export class RedirectFailedError extends Error {
    constructor(reason: string) {
        super(`The shopper did not leave for the payment page: ${reason}. Unlock your checkout so they can try again.`);
        this.name = ErrorEnum.REDIRECT_FAILED;
    }
}
