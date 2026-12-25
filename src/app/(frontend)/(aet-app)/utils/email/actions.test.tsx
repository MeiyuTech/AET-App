import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  resendEmail,
  getApplicationConfirmationEmailHTML,
  sendPaymentConfirmationEmail,
} from './actions'
import { getPayload } from 'payload'
import { render } from '@react-email/render'
import { ApplicationConfirmationEmail } from '../../components/Email/templates/ApplicationConfirmation/ApplicationConfirmationEmail'
import { ApplicationData } from '../../components/FCEApplicationForm/types'
import { EmailOptions } from './config'
import React from 'react'

const send = vi.hoisted(() => vi.fn())
vi.mock('resend', () => ({
  Resend: class {
    emails = { send }
  },
}))

// Mock dependencies
vi.mock('payload', () => ({
  getPayload: vi.fn(),
}))

vi.mock('@react-email/render', () => ({
  render: vi.fn().mockReturnValue('<div>Mocked HTML</div>'),
}))

/* @deprecated */
vi.mock('emails', () => ({
  ApplicationConfirmationEmail: vi.fn().mockImplementation(() => null),
}))

describe('Email Actions', () => {
  // Store original environment variables
  const originalEnv = { ...process.env }

  // Mock payload instance
  const mockPayload = {
    sendEmail: vi.fn().mockResolvedValue({ success: true }),
  }

  beforeEach(() => {
    // Reset mocks before each test
    vi.clearAllMocks()

    // Set up environment variables for testing
    process.env.RESEND_DEFAULT_FROM_ADDRESS = 'test@example.com'
    process.env.RESEND_DEFAULT_FROM_NAME = 'Test Sender'
    process.env.RESEND_DEFAULT_CC_ADDRESS = 'cc@example.com'
    process.env.RESEND_DEFAULT_BCC_ADDRESS = 'bcc@example.com'

    // Mock getPayload to return our mock payload instance
    vi.mocked(getPayload).mockResolvedValue(
      mockPayload as unknown as Awaited<ReturnType<typeof getPayload>>
    )
  })

  afterEach(() => {
    // Restore original environment variables
    process.env = { ...originalEnv }
  })

  describe('resendEmail', () => {
    it('should send an email successfully', async () => {
      // Arrange
      const emailOptions: EmailOptions = {
        to: 'recipient@example.com',
        subject: 'Test Subject',
        html: '<p>Test HTML</p>',
      }

      // Act
      const result = await resendEmail(emailOptions)

      // Assert
      expect(getPayload).toHaveBeenCalled()
      expect(mockPayload.sendEmail).toHaveBeenCalledWith({
        from: 'Test Sender <test@example.com>',
        to: 'recipient@example.com',
        cc: 'cc@example.com',
        bcc: 'bcc@example.com',
        subject: 'Test Subject',
        html: '<p>Test HTML</p>',
      })
      expect(result).toEqual({ success: true, message: 'Email sent successfully' })
    })

    it('should use provided cc and bcc addresses when specified', async () => {
      // Arrange
      const emailOptions: EmailOptions = {
        to: 'recipient@example.com',
        subject: 'Test Subject',
        html: '<p>Test HTML</p>',
        cc: 'custom-cc@example.com',
        bcc: 'custom-bcc@example.com',
      }

      // Act
      await resendEmail(emailOptions)

      // Assert
      expect(mockPayload.sendEmail).toHaveBeenCalledWith({
        from: 'Test Sender <test@example.com>',
        to: 'recipient@example.com',
        cc: 'custom-cc@example.com',
        bcc: 'custom-bcc@example.com',
        subject: 'Test Subject',
        html: '<p>Test HTML</p>',
      })
    })

    it('should throw an error when RESEND_DEFAULT_FROM_ADDRESS is not set', async () => {
      // Arrange
      process.env.RESEND_DEFAULT_FROM_ADDRESS = undefined
      const emailOptions: EmailOptions = {
        to: 'recipient@example.com',
        subject: 'Test Subject',
        html: '<p>Test HTML</p>',
      }

      // Act & Assert
      await expect(resendEmail(emailOptions)).rejects.toThrow(
        'RESEND_DEFAULT_FROM_ADDRESS is not set'
      )
    })

    it('should throw an error when RESEND_DEFAULT_FROM_NAME is not set', async () => {
      // Arrange
      process.env.RESEND_DEFAULT_FROM_NAME = undefined
      const emailOptions: EmailOptions = {
        to: 'recipient@example.com',
        subject: 'Test Subject',
        html: '<p>Test HTML</p>',
      }

      // Act & Assert
      await expect(resendEmail(emailOptions)).rejects.toThrow('RESEND_DEFAULT_FROM_NAME is not set')
    })

    it('should handle errors from payload.sendEmail', async () => {
      // Arrange
      const error = new Error('Email sending failed')
      mockPayload.sendEmail.mockRejectedValueOnce(error)

      const emailOptions: EmailOptions = {
        to: 'recipient@example.com',
        subject: 'Test Subject',
        html: '<p>Test HTML</p>',
      }

      // Act & Assert
      await expect(resendEmail(emailOptions)).rejects.toThrow('Email sending failed')
    })
  })

  it('uses one Resend key for a receipt across retries and preserves the office recipients', async () => {
    process.env.RESEND_API_KEY = 'test-only'
    const app = { office: 'Miami', email: 'payer@example.invalid' } as ApplicationData
    const notify = () =>
      sendPaymentConfirmationEmail('app', app, '2026-01-01', '120.00', 'pi_test', '2026-01-08')
    send
      .mockResolvedValueOnce({ error: { name: 'temporary' } })
      .mockResolvedValueOnce({ data: { id: 'mock' } })
    await expect(notify()).rejects.toThrow('Payment confirmation delivery failed')
    await expect(notify()).resolves.toMatchObject({ success: true })
    for (const [payload, options] of send.mock.calls) {
      expect(payload).toMatchObject({
        from: 'Test Sender <test@example.com>',
        to: app.email,
        cc: ['info@americantranslationservice.com'],
        bcc: 'bcc@example.com',
        subject: 'AET Services Payment Confirmation',
        html: '<div>Mocked HTML</div>',
      })
      expect(options).toEqual({ idempotencyKey: 'aet-app-confirmation-pi_test' })
    }
    expect(send).toHaveBeenCalledTimes(2)
    expect(mockPayload.sendEmail).not.toHaveBeenCalled()
  })

  describe('getApplicationConfirmationEmailHTML', () => {
    it('should generate HTML for application confirmation email', async () => {
      // Arrange
      const applicationId = 'test-123'
      const application: ApplicationData = {
        firstName: 'John',
        lastName: 'Doe',
        status: 'submitted',
        submitted_at: new Date().toISOString(),
        due_amount: 100,
        payment_status: 'pending',
        payment_id: null,
        paid_at: null,
        additionalServices: ['pdf_only'],
        additionalServicesQuantity: {
          extra_copy: 0,
          pdf_with_hard_copy: 0,
          pdf_only: 1,
        },
      }

      // Create a spy on React.createElement
      const createElementSpy = vi.spyOn(React, 'createElement')

      // Act
      const result = await getApplicationConfirmationEmailHTML(
        applicationId,
        application,
        'https://app.americantranslationservice.com/status?applicationId=test-123'
      )

      // Assert
      // Check that React.createElement was called with the correct arguments
      expect(createElementSpy).toHaveBeenCalledWith(ApplicationConfirmationEmail, {
        applicationId,
        application,
        paymentLink: 'https://app.americantranslationservice.com/status?applicationId=test-123',
      })

      // Check that render was called and returned the expected result
      expect(render).toHaveBeenCalled()
      expect(result).toBe('<div>Mocked HTML</div>')

      // Restore the spy
      createElementSpy.mockRestore()
    })
  })
})
