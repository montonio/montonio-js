import { RedirectFailedError } from '../../common/exceptions/exceptions';

export interface NavigateOptions {
    url: string;
    method?: string;
    fields?: Record<string, string>;
}

const TIME_LIMIT_IN_MS = 30000;

/**
 * Takes the whole window to another page. It shows nothing of its own: the merchant's page shows its progress.
 * The promise never resolves: it rejects when the shopper is still on this page after 30 seconds,
 * or is back on it through the browser's Back button.
 */
export function navigate({ url, method = 'GET', fields }: NavigateOptions): Promise<never> {
    return new Promise((_, reject) => {
        if (!/^https?:$/.test(new URL(url, window.location.href).protocol)) {
            reject(new RedirectFailedError('the address is not a web page'));
            return;
        }

        const stay = (reason: string): void => {
            clearTimeout(timeoutId);
            window.removeEventListener('pageshow', onPageShow);
            reject(new RedirectFailedError(reason));
        };
        const timeoutId = setTimeout(() => stay('the browser stayed on this page for 30 seconds'), TIME_LIMIT_IN_MS);
        // Browsers bring this page back as it was left, still waiting
        const onPageShow = (event: PageTransitionEvent): void => {
            if (event.persisted) {
                stay('they came back with the Back button');
            }
        };
        window.addEventListener('pageshow', onPageShow);

        if (!fields && method.toUpperCase() === 'GET') {
            window.location.assign(url);
        } else {
            submitForm(url, method, fields ?? {});
        }
    });
}

function submitForm(url: string, method: string, fields: Record<string, string>): void {
    const form = document.createElement('form');
    form.method = method;
    form.action = url;
    form.style.display = 'none';

    for (const [name, value] of Object.entries(fields)) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = name;
        input.value = value;
        form.appendChild(input);
    }

    document.body.appendChild(form);
    form.submit();
}
