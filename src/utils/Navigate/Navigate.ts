import { RedirectFailedError } from '../../common/exceptions/exceptions';

export interface NavigateOptions {
    url: string;
    method?: string;
    fields?: Record<string, string>;
}

const TIME_LIMIT_IN_MS = 30000;

/**
 * Takes the whole window to another page, behind a full-screen spinner.
 * The promise never resolves: it rejects when the shopper is still on this page after 30 seconds,
 * or is back on it through the browser's Back button.
 */
export function navigate({ url, method = 'GET', fields }: NavigateOptions): Promise<never> {
    return new Promise((_, reject) => {
        if (!/^https?:$/.test(new URL(url, window.location.href).protocol)) {
            reject(new RedirectFailedError('the address is not a web page'));
            return;
        }

        const overlay = showOverlay();
        const stay = (reason: string): void => {
            clearTimeout(timeoutId);
            window.removeEventListener('pageshow', onPageShow);
            overlay.remove();
            reject(new RedirectFailedError(reason));
        };
        const timeoutId = setTimeout(() => stay('the browser stayed on this page for 30 seconds'), TIME_LIMIT_IN_MS);
        // Browsers bring this page back as it was left, spinner included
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

function showOverlay(): HTMLElement {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'progressbar');
    overlay.setAttribute('aria-busy', 'true');
    Object.assign(overlay.style, {
        position: 'fixed',
        top: '0',
        left: '0',
        width: '100vw',
        height: '100vh',
        zIndex: '2147483647',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(255, 255, 255, 0.92)',
    });

    const spinner = document.createElement('div');
    Object.assign(spinner.style, {
        width: '40px',
        height: '40px',
        boxSizing: 'border-box',
        border: '3px solid #e0e0e6',
        borderTopColor: '#442dd2',
        borderRadius: '50%',
    });
    // Animated from script: a merchant's Content-Security-Policy may refuse an injected stylesheet
    spinner.animate?.([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], {
        duration: 800,
        iterations: Infinity,
    });

    overlay.appendChild(spinner);
    document.body.appendChild(overlay);

    return overlay;
}
