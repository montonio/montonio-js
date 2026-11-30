import { MontonioUsageError } from '../../common/exceptions/exceptions';

/**
 * Get an element from a CSS selector or HTMLElement
 * @param selector CSS selector string or HTMLElement
 * @returns HTMLElement
 * @throws MontonioUsageError if element is not found
 */
export function getElement(selector: string | HTMLElement): HTMLElement {
    if (typeof selector === 'string') {
        const element = document.querySelector(selector);
        if (!element || !(element instanceof HTMLElement)) {
            throw new MontonioUsageError(
                `No element matches '${selector}'. Mount after that element is in the page, or pass the element itself.`,
            );
        }
        return element;
    }

    return selector;
}
