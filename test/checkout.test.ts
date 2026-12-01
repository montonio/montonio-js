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
const gatewayUrl = { url: `${CHECKOUT_ORIGIN}/pay?sessionUuid=${sessionUuid}&mode=embedded` };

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
            let src = '';
            element.loads = 0;
            Object.defineProperty(element, 'src', {
                get: () => src,
                set: (value: string) => {
                    src = value;
                    (element.loads as number)++;
                },
            });
            frames.push(element);
        }

        return element;
    };

    const response = (status: number, body: object): object => ({
        ok: status < 400,
        status,
        statusText: 'Bad Request',
        json: async () => body,
    });

    const answer = (status: number, body: object): void => {
        fetchMock.mockResolvedValue(response(status, body));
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
        answer(200, gatewayUrl);

        (['log', 'warn', 'error'] as const).forEach((level) => vi.spyOn(console, level).mockImplementation(() => {}));
        vi.stubGlobal('window', page);
        vi.stubGlobal('document', { createElement: fakeElement, body: fakeElement('body') });
        vi.stubGlobal('fetch', fetchMock);
        vi.stubGlobal('__MONTONIO_JS_VERSION__', 'test');
    });

    afterEach(() => {
        vi.useRealTimers();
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

    it.each([undefined, {}, { paymentMethod: 'all' as const }])(
        'asks for the whole payment step when no method is named (%j)',
        async (options) => {
            await mount(newCheckout().element('payment', options));

            expect(new URL(fetchMock.mock.calls[0][0], 'https://stargate.example').search).toBe('?element=payment');
        },
    );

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

    it('refuses a country that is not a two-letter code, and takes an empty one as none', () => {
        expect(() => newCheckout({ country: 'Estonia' })).toThrow(/country must be a two-letter country code/);
        expect(() => newCheckout({ country: '' })).not.toThrow();
    });

    it('puts nothing on the page when it is destroyed while it asks for the element', async () => {
        let respond!: (response: object) => void;
        fetchMock.mockReturnValue(new Promise((resolve) => (respond = resolve)));
        const checkout = newCheckout();
        const element = checkout.element('payment');
        const mounting = element.mount(fakeElement('div') as unknown as HTMLElement);

        checkout.destroy();
        respond(response(200, gatewayUrl));
        await mounting;

        expect(frames).toHaveLength(0);
        expect(element.mounted).toBe(false);
    });

    it('can be mounted again at once after an unmount while it loads, also on a destroyed checkout', async () => {
        const checkout = newCheckout();
        const element = checkout.element('payment');
        const loading = element.mount(fakeElement('div') as unknown as HTMLElement);
        await vi.waitFor(() => expect(frames).toHaveLength(1));

        checkout.destroy();
        await loading;
        const frame = await mount(element);

        checkout.submitPayment(element);
        expect(frame.contentWindow.postMessage).toHaveBeenCalledWith(
            { name: 'montonio:checkout.submitPayment' },
            CHECKOUT_ORIGIN,
        );
    });

    it('hands the merchant the return address of a completed payment', async () => {
        const frame = await mount(newCheckout().element('payment'));
        answer(200, { merchantReturnUrl: 'https://shop.example/thanks', orderToken: 'token', paymentStatus: 'PAID' });

        receive(frame, 'montonio:checkout.paymentCompleted', { paymentIntentUuid: 'pi-1' });

        await vi.waitFor(() =>
            expect(onSuccess).toHaveBeenCalledWith({
                returnUrl: 'https://shop.example/thanks',
                orderToken: 'token',
                paymentStatus: 'PAID',
            }),
        );
    });

    it('tells the merchant once when two elements report the same payment', async () => {
        const checkout = newCheckout();
        const cardFrame = await mount(checkout.element('payment', { paymentMethod: 'cardPayments' }));
        const bankFrame = await mount(checkout.element('payment', { paymentMethod: 'paymentInitiation' }));
        answer(200, { merchantReturnUrl: 'https://shop.example/thanks', orderToken: 'token', paymentStatus: 'PAID' });

        receive(cardFrame, 'montonio:checkout.paymentCompleted', { paymentIntentUuid: 'pi-1' });
        receive(bankFrame, 'montonio:checkout.paymentCompleted', { paymentIntentUuid: 'pi-1' });
        await vi.waitFor(() => expect(onSuccess).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve));

        expect(onSuccess).toHaveBeenCalledTimes(1);
    });

    it("leaves onError alone when the merchant's onSuccess throws", async () => {
        const checkout = newCheckout();
        await mount(checkout.element('payment'));
        answer(200, { merchantReturnUrl: 'https://shop.example/thanks', orderToken: 'token', paymentStatus: 'PAID' });
        onSuccess.mockImplementation(() => {
            throw new Error('merchant bug');
        });

        // Called directly: through a message the rejection has no one to catch it
        const completed = (
            checkout as unknown as { handlePaymentCompleted(uuid: string): Promise<void> }
        ).handlePaymentCompleted('pi-1');

        await expect(completed).rejects.toThrow('merchant bug');
        expect(onError).not.toHaveBeenCalled();
    });

    it('takes the same payment again after its result could not be fetched', async () => {
        const frame = await mount(newCheckout().element('payment'));
        vi.useFakeTimers();
        fetchMock.mockRejectedValue(new Error('offline'));
        receive(frame, 'montonio:checkout.paymentCompleted', { paymentIntentUuid: 'pi-1' });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(onError).toHaveBeenCalledTimes(1);

        answer(200, { merchantReturnUrl: 'https://shop.example/thanks', orderToken: 'token', paymentStatus: 'PAID' });
        receive(frame, 'montonio:checkout.paymentCompleted', { paymentIntentUuid: 'pi-1' });
        await vi.advanceTimersByTimeAsync(0);

        expect(onSuccess).toHaveBeenCalledTimes(1);
    });

    it('gives up on the result of a completed payment after ten failed tries', async () => {
        const frame = await mount(newCheckout().element('payment'));
        vi.useFakeTimers();
        fetchMock.mockClear();
        fetchMock.mockRejectedValue(new Error('offline'));

        receive(frame, 'montonio:checkout.paymentCompleted', { paymentIntentUuid: 'pi-1' });
        await vi.advanceTimersByTimeAsync(60_000);

        expect(fetchMock).toHaveBeenCalledTimes(10);
        expect(onError).toHaveBeenCalledTimes(1);
    });

    it('starts the element over when the window never leaves, so the shopper can pay again', async () => {
        const checkout = newCheckout({ locale: 'et' });
        const element = checkout.element('payment');
        const frame = await mount(element);
        receive(frame, 'montonio:checkout.paymentFormChanged', { isValid: true });
        checkout.updateOptions({ locale: 'fi' });
        vi.useFakeTimers();

        receive(frame, 'montonio:checkout.redirect', { redirectUrl: 'https://bank.example/pay' });
        await vi.advanceTimersByTimeAsync(30_000);

        expect(onError.mock.calls[0][0].name).toBe('REDIRECT_FAILED');
        expect(frame.loads).toBe(2);
        expect(element.isValid).toBe(false);

        receive(frame, 'montonio:checkout.paymentComponentReady');
        expect(frame.contentWindow.postMessage).toHaveBeenLastCalledWith(
            { name: 'montonio:checkout.changeLocale', payload: { locale: 'fi' } },
            CHECKOUT_ORIGIN,
        );
    });

    it('says nothing about a redirect once the checkout is destroyed', async () => {
        const checkout = newCheckout();
        const frame = await mount(checkout.element('payment'));
        vi.useFakeTimers();

        receive(frame, 'montonio:checkout.redirect', { redirectUrl: 'https://bank.example/pay' });
        checkout.destroy();
        await vi.advanceTimersByTimeAsync(30_000);

        expect(onError).not.toHaveBeenCalled();
    });
});
