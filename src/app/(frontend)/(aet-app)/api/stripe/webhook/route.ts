import { NextResponse } from 'next/server'
import { Stripe } from 'stripe'
import { getStripeConfig } from '../../../utils/stripe/config'
import { handleCheckout, handleRefund, belongsToNewSite, SettlementError } from './settlement'

// Keep settling existing sessions even when the customer portal has moved.
export async function POST(req: Request) {
  const signature = req.headers.get('stripe-signature')
  if (!signature) return new NextResponse('No signature', { status: 400 })

  const config = await getStripeConfig()
  const stripe = new Stripe(config.secretKey)
  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(await req.text(), signature, config.webhookSecret)
  } catch {
    return new NextResponse('Invalid signature', { status: 400 })
  }
  if (event.livemode !== (config.mode === 'live')) {
    return new NextResponse('Wrong Stripe mode', { status: 400 })
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
      case 'checkout.session.expired':
        if (!belongsToNewSite(event.data.object)) {
          await handleCheckout(stripe, event.data.object, event.type === 'checkout.session.expired')
        }
        break
      case 'charge.refunded':
        if (!belongsToNewSite(event.data.object)) await handleRefund(stripe, event.data.object)
        break
    }
    return new NextResponse('Received', { status: 200 })
  } catch (error) {
    // Never log applicant data or raw provider responses. A non-2xx asks Stripe to retry.
    console.error(
      'Legacy Stripe delivery failed',
      event.id,
      event.type,
      error instanceof SettlementError ? error.message : 'provider error'
    )
    return new NextResponse('Settlement could not be verified', { status: 500 })
  }
}
