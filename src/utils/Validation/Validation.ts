import { CheckoutOptions, LocaleEnum, UpdatableCheckoutOptions } from '../../components/MontonioCheckout/types';
import { Environment } from '../../services/Config/types';
import { CheckoutOptionsValidationError } from '../../common/exceptions/exceptions';

/**
 * UUID regex pattern for validation
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateLocaleAndCountry({ locale, country }: UpdatableCheckoutOptions, errors: string[]): void {
    if (locale !== undefined && locale !== null) {
        const validLocales = Object.values(LocaleEnum);
        if (!validLocales.includes(locale)) {
            errors.push(`locale must be one of: ${validLocales.join(', ')}. Received: '${locale}'`);
        }
    }

    if (country !== undefined && country !== null && !/^[A-Za-z]{2}$/.test(country)) {
        errors.push(`country must be a two-letter country code such as 'EE'. Received: '${country}'`);
    }
}

/**
 * Validates CheckoutOptions and throws CheckoutOptionsValidationError if validation fails.
 * Collects all validation errors before throwing.
 */
export function validateCheckoutOptions(options: CheckoutOptions): void {
    const errors: string[] = [];

    if (!options) {
        throw new CheckoutOptionsValidationError(['CheckoutOptions object is required']);
    }

    // Validate sessionUuid
    if (options.sessionUuid === undefined || options.sessionUuid === null) {
        errors.push('sessionUuid is required');
    } else if (typeof options.sessionUuid !== 'string') {
        errors.push('sessionUuid must be a string');
    } else if (!UUID_PATTERN.test(options.sessionUuid)) {
        errors.push(`sessionUuid must be a valid UUID format. Received: '${options.sessionUuid}'`);
    }

    // Validate onSuccess callback
    if (!options.onSuccess) {
        errors.push('onSuccess callback is required');
    } else if (typeof options.onSuccess !== 'function') {
        errors.push('onSuccess must be a function');
    }

    // Validate onError callback
    if (!options.onError) {
        errors.push('onError callback is required');
    } else if (typeof options.onError !== 'function') {
        errors.push('onError must be a function');
    }

    validateLocaleAndCountry(options, errors);

    // Validate environment (optional)
    if (options.environment !== undefined && options.environment !== null) {
        const validEnvironments = Object.values(Environment);
        if (!validEnvironments.includes(options.environment as Environment)) {
            errors.push(`environment must be one of: production, sandbox. Received: '${options.environment}'`);
        }
    }

    // Throw if there are any validation errors
    if (errors.length > 0) {
        throw new CheckoutOptionsValidationError(errors);
    }
}

/**
 * Validates UpdatableCheckoutOptions and throws CheckoutOptionsValidationError if validation fails.
 * Collects all validation errors before throwing.
 */
export function validateUpdatableCheckoutOptions(options: UpdatableCheckoutOptions): void {
    const errors: string[] = [];

    validateLocaleAndCountry(options, errors);

    // Throw if there are any validation errors
    if (errors.length > 0) {
        throw new CheckoutOptionsValidationError(errors);
    }
}
