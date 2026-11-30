import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@datadog/browser-logs', () => ({
    datadogLogs: {
        init: vi.fn(),
        setGlobalContext: vi.fn(),
        setGlobalContextProperty: vi.fn(),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    },
}));

import { MontonioCheckout, PaymentElement } from '../src';

const CHECKOUT_ORIGIN = 'https://checkout.example';
const sessionUuid = '0b9ad9c4-6b8f-4d9c-8a53-6f5d4f0f6b11';

interface FakeElement {
    tag: string;
    style: Record<string, string>;
    children: FakeElement[];
    contentWindow: { postMessage: ReturnType<typeof vi.fn> };
    [key: string]: unknown;
}

describe('MontonioCheckout', () => {
    let page: EventTarget & { location: { href: string; assign: ReturnType<typeof vi.fn> } };
    let frames: FakeElement[];
    let fetchMock: ReturnType<typeof vi.fn>;
    let onSuccess: ReturnType<typeof vi.fn>;
    let onError: ReturnType<typeof vi.fn>;

    const fakeElement = (tag: string): FakeElement => {
        const element: FakeElement = {
            tag,
            style: {},
            children: [],
            contentWindow: { postMessage: vi.fn() },
            setAttribute: vi.fn(),
            appendChild: (child: FakeElement) => element.children.push(child),
            removeChild: vi.fn(),
            remove: vi.fn(),
            submit: vi.fn(),
        };
        if (tag === 'iframe') {
            frames.push(element);
        }

        return element;
    };

    const answer = (status: number, body: object): void => {
        fetchMock.mockResolvedValue({ ok: status < 400, status, statusText: 'Bad Request', json: async () => body });
    };

    const receive = (frame: FakeElement, name: string, payload?: object, origin = CHECKOUT_ORIGIN): void => {
        page.dispatchEvent(
            Object.assign(new Event('message'), { data: { name, payload }, origin, source: frame.contentWindow }),
        );
    };

    const newCheckout = (options: object = {}): MontonioCheckout =>
        new MontonioCheckout({ sessionUuid, onSuccess, onError, ...options });

    /** Mounts the element and plays the iframe's part: it says it is ready */
    const mount = async (element: PaymentElement): Promise<FakeElement> => {
        const framesBefore = frames.length;
        const mounting = element.mount(fakeElement('div') as unknown as HTMLElement);
        await vi.waitFor(() => expect(frames).toHaveLength(framesBefore + 1));
        const frame = frames[frames.length - 1];
        receive(frame, 'montonio:checkout.paymentComponentReady');
        await mounting;

        return frame;
    };

    beforeEach(() => {
        frames = [];
        page = Object.assign(new EventTarget(), {
            location: { href: 'https://shop.example/checkout', assign: vi.fn() },
        });
        fetchMock = vi.fn();
        onSuccess = vi.fn();
        onError = vi.fn();
        answer(200, { url: `${CHECKOUT_ORIGIN}/pay?sessionUuid=${sessionUuid}&mode=embedded` });

        (['log', 'warn', 'error'] as const).forEach((level) => vi.spyOn(console, level).mockImplementation(() => {}));
        vi.stubGlobal('window', page);
        vi.stubGlobal('document', { createElement: fakeElement, body: fakeElement('body') });
        vi.stubGlobal('fetch', fetchMock);
        vi.stubGlobal('__MONTONIO_JS_VERSION__', 'test');
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('asks for the element by its name, method, language and country', async () => {
        const checkout = newCheckout({ locale: 'et', country: 'EE' });

        await mount(checkout.element('payment', { paymentMethod: 'paymentInitiation' }));

        expect(new URL(fetchMock.mock.calls[0][0], 'https://stargate.example').search).toBe(
            '?element=payment&paymentMethod=paymentInitiation&preferredLocale=et&preferredCountry=EE',
        );
    });

    it('hears only the origin it loaded the element from, and writes only to it', async () => {
        const checkout = newCheckout();
        const element = checkout.element('payment');
        const frame = await mount(element);

        receive(frame, 'montonio:checkout.paymentFormChanged', { isValid: true }, 'https://elsewhere.example');
        expect(element.isValid).toBe(false);

        receive(frame, 'montonio:checkout.paymentFormChanged', { isValid: true });
        expect(element.isValid).toBe(true);

        checkout.submitPayment();
        expect(frame.contentWindow.postMessage).toHaveBeenCalledWith(
            { name: 'montonio:checkout.submitPayment' },
            CHECKOUT_ORIGIN,
        );
    });

    it('sends a new language and country to mounted elements', async () => {
        const checkout = newCheckout({ locale: 'et' });
        const frame = await mount(checkout.element('payment'));

        checkout.updateOptions({ locale: 'et', country: 'LV' });

        expect(frame.contentWindow.postMessage).toHaveBeenCalledTimes(1);
        expect(frame.contentWindow.postMessage).toHaveBeenCalledWith(
            { name: 'montonio:checkout.changeCountry', payload: { country: 'LV' } },
            CHECKOUT_ORIGIN,
        );
    });

    it('needs to be told which element pays once two are mounted', async () => {
        const checkout = newCheckout();
        const card = checkout.element('payment', { paymentMethod: 'cardPayments' });
        const bank = checkout.element('payment', { paymentMethod: 'paymentInitiation' });
        const cardFrame = await mount(card);
        const bankFrame = await mount(bank);

        expect(() => checkout.submitPayment()).toThrow(/Pass the one the shopper pays with/);

        checkout.submitPayment(bank);
        expect(bankFrame.contentWindow.postMessage).toHaveBeenCalledTimes(1);
        expect(cardFrame.contentWindow.postMessage).not.toHaveBeenCalled();
    });

    it('says how to get an element mounted when there is none', () => {
        expect(() => newCheckout().submitPayment()).toThrow(/checkout\.element\('payment'\)/);
    });

    it('takes the window to the payment page, and tells the merchant when the shopper comes back', async () => {
        const checkout = newCheckout();
        const frame = await mount(checkout.element('payment'));

        receive(frame, 'montonio:checkout.redirect', { redirectUrl: 'https://bank.example/pay?id=1' });
        expect(page.location.assign).toHaveBeenCalledWith('https://bank.example/pay?id=1');
        expect(onError).not.toHaveBeenCalled();

        page.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
        await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
        expect(onError.mock.calls[0][0].name).toBe('REDIRECT_FAILED');
    });

    it('posts a form when the payment page wants one', async () => {
        const checkout = newCheckout();
        const frame = await mount(checkout.element('payment'));
        const body = (document as unknown as { body: FakeElement }).body;

        receive(frame, 'montonio:checkout.startPaymentAuth', {
            paymentAuthData: {
                type: 'redirect',
                redirectUrl: 'https://issuer.example/3ds',
                redirectMethod: 'POST',
                formData: { PaReq: 'abc' },
            },
        });

        const form = body.children.find(({ tag }) => tag === 'form')!;
        expect(form).toMatchObject({ method: 'POST', action: 'https://issuer.example/3ds' });
        expect(form.children[0]).toMatchObject({ name: 'PaReq', value: 'abc' });
        expect(form.submit).toHaveBeenCalled();
    });

    it('refuses to leave for an address that is not a web page', async () => {
        const checkout = newCheckout();
        const frame = await mount(checkout.element('payment'));

        receive(frame, 'montonio:checkout.redirect', { redirectUrl: 'javascript:alert(1)' });

        await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
        expect(page.location.assign).not.toHaveBeenCalled();
    });

    it("passes on the API's reason and the fix when the store is not on the unified checkout", async () => {
        answer(400, { statusCode: 400, message: 'ELEMENT_NOT_AVAILABLE' });
        const element = newCheckout().element('payment', { paymentMethod: 'paymentInitiation' });

        await expect(element.mount(fakeElement('div') as unknown as HTMLElement)).rejects.toThrow(
            /ELEMENT_NOT_AVAILABLE.*unified checkout.*montonio-js 1\.x/,
        );
        expect(element.mounted).toBe(false);
    });

    it('lists what the API found wrong with the options', async () => {
        answer(400, { statusCode: 400, message: ['element must be one of the following values: payment'] });

        await expect(
            newCheckout()
                .element('paymnt' as 'payment')
                .mount(fakeElement('div') as unknown as HTMLElement),
        ).rejects.toThrow('Montonio API answered 400: element must be one of the following values: payment.');
    });

    it('refuses a country that is not a two-letter code', () => {
        expect(() => newCheckout({ country: 'Estonia' })).toThrow(/country must be a two-letter country code/);
    });
});
