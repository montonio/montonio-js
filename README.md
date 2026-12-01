# Montonio JS SDK

This package allows you to integrate the Montonio checkout experience into the front-end of your store, enabling your customers to pay with Montonio payment methods.

This is a front-end library. Server-side code and configuration is required to complete the integration. Please visit the [Montonio Documentation](https://docs.montonio.com/) for full integration guides.

# Installation

We support installation both as a JavaScript module (ESM) and as an embedded script tag (UMD).

## ES Module

1. Install the package using npm or yarn:

```bash
npm install @montonio/montonio-js@next
```

2.x is published under the `next` tag for now. A plain `npm install @montonio/montonio-js` installs 1.x.

2. Import the library in your JavaScript code:

```javascript
import { MontonioCheckout } from '@montonio/montonio-js';
```

## Embedded script tag

To embed the classic UMD version of the library, you can include the following script tag in your HTML file:

```html
<script src="https://js.montonio.com/2.x.x/montonio.umd.js"></script>
```

In this case, the library and its components will be available in the global object `window.Montonio`:

```javascript
const { MontonioCheckout } = window.Montonio;
```

The following examples use the async/await syntax. If you are using `<script>` tags (e.g. in some PHP-based frameworks), you can use `<script type="module">` to use the async/await syntax. Alternatively, you can use the `then` and `catch` syntax for the same effect.

# Usage

montonio-js 2.x needs Montonio's unified checkout enabled for the store, sandbox stores included. Ask Montonio to enable it. A store without it embeds card payments with [montonio-js 1.x](https://www.npmjs.com/package/@montonio/montonio-js/v/1.2.0).

Your server creates a Montonio Session and hands its UUID to the page. Follow the [Embedded Cards](https://docs.montonio.com/api/stargate/guides/embedded-cards) guide for the server side: creating the session and the order is the same for every element.

```javascript
import { MontonioCheckout } from '@montonio/montonio-js'; // ES Module usage. See above for UMD imports

const checkout = new MontonioCheckout({
    sessionUuid: 'session-uuid', // the session your server created
    environment: 'sandbox', // defaults to 'production'
    locale: 'et', // defaults to the store's language
    country: 'EE', // the shopper's country: the bank list opens on it
    onSuccess: (result) => (window.location.href = result.returnUrl),
    onError: (error) => unlockYourCheckout(error),
    onActionRequired: ({ action }) => {
        // A 3DS challenge opened inside the element: scroll the shopper to the element
        // and make sure it can be interacted with
        if (action === 'scrollIntoView') {
            document.querySelector('#montonio-payment').scrollIntoView({ behavior: 'smooth' });
        }
    },
});
await checkout.element('payment').mount('#montonio-payment');

// When the shopper clicks your Pay button:
checkout.validateOrReject(); // throws when the shopper's choice is not complete
await createOrderOnYourServer(); // an Order with the same sessionUuid
checkout.submitPayment();
```

### 1. Create the checkout

Create one `MontonioCheckout` per page.

| Option             | Required | What it is                                                                                                                                                                                                               |
| ------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sessionUuid`      | yes      | The UUID of the session created on your server.                                                                                                                                                                          |
| `environment`      | no       | `'production'` (default) or `'sandbox'`. Must be the environment whose API keys created the session.                                                                                                                     |
| `locale`           | no       | `'en'`, `'et'`, `'lt'`, `'lv'`, `'pl'`, `'ru'` or `'fi'`. Defaults to the store's language.                                                                                                                              |
| `country`          | no       | The shopper's country as a two-letter code, for example the billing country. The bank list opens on it when it has banks for the currency, until the shopper picks a country or a bank. Defaults to the store's country. |
| `onSuccess`        | yes      | Called with `{ returnUrl, orderToken, paymentStatus }` when a payment finishes on your page. Send the shopper to `returnUrl`.                                                                                            |
| `onError`          | yes      | Called with an `Error` when a payment fails or the shopper's choice is not complete. Unlock your checkout so the shopper can try again.                                                                                  |
| `onActionRequired` | no       | Called when the shopper has to do something inside the element, such as 3DS. When `payload.action` is `'scrollIntoView'`, scroll the element into view.                                                                  |

`checkout.updateOptions({ locale, country })` changes the language or the country later, for example when the shopper changes their billing country.

### 2. Mount the payment element

```html
<div id="montonio-payment"></div>
```

```javascript
const payment = checkout.element('payment');
await payment.mount('#montonio-payment'); // a CSS selector or an HTMLElement
```

The element shows the whole payment step: every payment method the store offers. `mount()` resolves once the shopper can use the element, or once the element is unmounted, whichever comes first.

To show each payment method in its own place on your page instead, see [one element per payment method](#alternative-one-element-per-payment-method).

`checkout.destroy()` takes it off the page.

### 3. Validate, create the order, submit

When the shopper clicks your Pay button, lock your checkout, then:

```javascript
try {
    checkout.validateOrReject();
} catch (error) {
    // The element already shows the shopper what is missing. Unlock your checkout.
    return;
}

await createOrderOnYourServer(); // see https://docs.montonio.com/api/stargate/guides/orders

checkout.submitPayment();
```

The Order must carry the same `sessionUuid` as the checkout, and a `payment.method`. You don't know what the shopper picked, and you don't need to: send any method your store offers, for example `paymentInitiation`. It is only a starting value. The shopper's choice in the element decides what is paid, and the paid Order carries the method that was used.

### 4. After the payment

- **A payment that finishes on your page** (a card, Google Pay) calls `onSuccess`. Send the shopper to `result.returnUrl`.
- **A payment that needs the shopper inside the element** (a 3DS challenge shown on your page) calls `onActionRequired` first, with the `action` to take. For `'scrollIntoView'`, scroll the element into view. Do nothing for an action you don't know: more may be added. If you put a loading overlay over the element, remove it so the shopper can continue. `onSuccess` or `onError` follows as usual.
- **A payment that continues elsewhere** (a bank, MobilePay, Apple Pay, 3DS at the card's bank) takes the whole window there. The SDK shows nothing of its own while the browser leaves, so keep your button's loading state on until `onSuccess` or `onError`. `onSuccess` is not called: the shopper comes back to the `returnUrl` of your Order, as in the redirect checkout.

Both ways the `returnUrl` carries the `order-token` query parameter. Validate it on your server before fulfilling the order.

### Alternative: one element per payment method

If your checkout lists the payment methods itself, for example as options next to other payment providers, mount one element per method instead of the whole payment step. `paymentMethod` says what an element shows:

| `paymentMethod`       | The element shows                                   |
| --------------------- | --------------------------------------------------- |
| `'all'` (default)     | The whole payment step, as above.                   |
| `'cardPayments'`      | The card form, Apple Pay, Google Pay and MobilePay. |
| `'paymentInitiation'` | Banks.                                              |

The default applies when `paymentMethod` is left out and when `element('payment')` gets no options at all.

```javascript
const card = checkout.element('payment', { paymentMethod: 'cardPayments' });
const bank = checkout.element('payment', { paymentMethod: 'paymentInitiation' });
await card.mount('#montonio-card');
await bank.mount('#montonio-banks');
```

The steps above apply, with three differences:

- **Say which element pays.** Pass the element the shopper pays with: `checkout.validateOrReject(bank)` and `checkout.submitPayment(bank)`. With several elements mounted, leaving it out is a `USAGE_ERROR`. `element.isValid` tells whether an element's choice is complete. You can use it, but we recommend keeping your Pay button enabled and calling `validateOrReject()` whether it is `true` or not: the element then shows the shopper what is missing.
- **`payment.method` of the Order** is the `paymentMethod` of that element: `cardPayments` or `paymentInitiation`.
- **`element.unmount()`** takes one element off the page. `checkout.destroy()` takes all of them.

### Errors

Every error has a `name` and a `message` that says what to change.

| `error.name`                        | When                                                                                                                 | What to do                                                                         |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `CHECKOUT_OPTIONS_VALIDATION_ERROR` | An option of `MontonioCheckout` or `updateOptions` is wrong. The message lists each one.                             | Fix the options.                                                                   |
| `USAGE_ERROR`                       | A method was called in a way that cannot work, for example `mount()` on a selector that matches nothing.             | Follow the message.                                                                |
| `API_ERROR`                         | Montonio's API refused a request. `error.status` and `error.detail` carry its answer.                                | Follow the message.                                                                |
| `ELEMENT_LOAD_TIMEOUT`              | An element did not load in 30 seconds.                                                                               | Allow the origin named in the message in your Content-Security-Policy `frame-src`. |
| `MONTONIO_CHECKOUT_NOT_INITIALIZED` | `validateOrReject()` or `submitPayment()` was called before an element was mounted.                                  | Await `mount()` first.                                                             |
| `VALIDATION_ERROR`                  | The shopper's choice is not complete. The element shows them what is missing.                                        | Unlock your checkout.                                                              |
| `PAYMENT_FAILED`                    | The payment was refused. `error.paymentFailedMessageData.declineCategory` may say why. The element shows the reason. | Unlock your checkout so the shopper can try again.                                 |
| `REDIRECT_FAILED`                   | The shopper was sent to another page to pay and is still, or again, on yours.                                        | Unlock your checkout so the shopper can try again.                                 |
| `FAILED_TO_FETCH_RETURN_URL`        | The payment succeeded but its result could not be fetched.                                                           | Do not let the shopper pay again. Wait for the webhook.                            |

`VALIDATION_ERROR` and `PAYMENT_FAILED` have `displayedInPaymentComponent: true`: the element already shows them to the shopper.

`PAYMENT_FAILED` also covers a payment that could not start. `error.paymentFailedMessageData.errorCode` says why:

| `errorCode`                    | When                                                            |
| ------------------------------ | --------------------------------------------------------------- |
| `ORDER_NOT_CREATED`            | No Order was created with the Session before `submitPayment()`. |
| `ORDER_EXPIRED`                | The Order's time to pay has passed.                             |
| `PAYMENT_METHOD_NOT_AVAILABLE` | The method the shopper chose can't be used for the Order.       |

# Upgrading from 1.x

1.x keeps working: it stays at `https://js.montonio.com/1.x.x/montonio.umd.js`, and a plain `npm install @montonio/montonio-js` keeps installing it. Upgrade once the unified checkout is enabled for your store.

| 1.x                                             | 2.x                                                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `await checkout.initialize('#container')`       | `await checkout.element('payment', { paymentMethod: 'cardPayments' }).mount('#container')` |
| `checkout.isValid`, `checkout.loaded`           | `element.isValid`, `element.mounted`                                                       |
| `updateOptions({ locale })` only after mounting | `updateOptions({ locale, country })` at any time                                           |

`validateOrReject()`, `submitPayment()`, `destroy()` and the three callbacks are unchanged.
