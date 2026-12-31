import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { isStudentMissingNextLesson } from "../src/client/performanceLabels.js";
import { productSchema } from "../src/server/schemas.js";
import {
  defaultCapabilitiesForKind,
  productDefaultPaymentTerms,
  productDefaultReminderAfter,
  productDefaultReminderBefore,
  productSupportsRecurrence,
  productTracksMissingNextEvent,
  productUsesPrepaidCredits,
} from "../src/shared/productCapabilities.js";
import type { AppConfigProductSummary, Customer } from "../src/shared/types.js";

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 1,
    full_name: "גן שמש",
    role: "גננת",
    id_number: "",
    phone: "+972501234567",
    email: "gan@example.com",
    address: "",
    city: "תל אביב",
    region: "",
    organization: "גן שמש",
    status: "active",
    products: [],
    next_contact_date: null,
    notes: "",
    followup_due_at: null,
    followup_sent_at: null,
    created_at: "2026-12-01T00:00:00Z",
    tags: "",
    source: "manual",
    ...overrides,
  };
}

describe("productCapabilities", () => {
  it("falls back to kind defaults when capability flags are unset", () => {
    const perf: AppConfigProductSummary = { title: "הופעה", kind: "performance" };
    assert.equal(productSupportsRecurrence(perf, "show"), false);
    assert.equal(productUsesPrepaidCredits(perf, "show"), false);
    assert.equal(productDefaultPaymentTerms(perf), "same_day");
    assert.equal(productDefaultReminderBefore(perf, "show"), false);
    assert.equal(productDefaultReminderAfter(perf, "show"), false);
    assert.equal(productTracksMissingNextEvent(perf, "show"), false);

    const lesson: AppConfigProductSummary = { title: "שיעור פיתוח קול", kind: "lesson" };
    assert.equal(productSupportsRecurrence(lesson, "vocal_lesson"), true);
    assert.equal(productUsesPrepaidCredits(lesson, "vocal_lesson"), true);
    assert.equal(productDefaultPaymentTerms(lesson), "same_day");
    assert.equal(productDefaultReminderBefore(lesson, "vocal_lesson"), true);
    assert.equal(productDefaultReminderAfter(lesson, "vocal_lesson"), true);
    assert.equal(productTracksMissingNextEvent(lesson, "vocal_lesson"), true);
  });

  it("respects explicit overrides for kindergarten-style products", () => {
    const kindergarten: AppConfigProductSummary = {
      title: "גני ילדים",
      kind: "performance",
      supports_recurrence: true,
      uses_prepaid_credits: false,
      default_payment_terms: "end_of_month",
      default_reminder_before: false,
      default_reminder_after: true,
      track_missing_next_event: false,
    };

    assert.equal(productSupportsRecurrence(kindergarten, "kindergarten"), true);
    assert.equal(productUsesPrepaidCredits(kindergarten, "kindergarten"), false);
    assert.equal(productDefaultPaymentTerms(kindergarten), "end_of_month");
    assert.equal(productDefaultReminderBefore(kindergarten, "kindergarten"), false);
    assert.equal(productDefaultReminderAfter(kindergarten, "kindergarten"), true);
    assert.equal(productTracksMissingNextEvent(kindergarten, "kindergarten"), false);
  });

  it("defaultCapabilitiesForKind matches lesson vs performance defaults", () => {
    assert.deepEqual(defaultCapabilitiesForKind("performance"), {
      supports_recurrence: false,
      uses_prepaid_credits: false,
      default_payment_terms: "same_day",
      default_reminder_before: false,
      default_reminder_after: false,
      track_missing_next_event: false,
    });
    assert.deepEqual(defaultCapabilitiesForKind("lesson"), {
      supports_recurrence: true,
      uses_prepaid_credits: true,
      default_payment_terms: "same_day",
      default_reminder_before: true,
      default_reminder_after: true,
      track_missing_next_event: true,
    });
  });

  it("isStudentMissingNextLesson respects track_missing_next_event", () => {
    const products: Record<string, AppConfigProductSummary> = {
      vocal_lesson: {
        title: "שיעור פיתוח קול",
        kind: "lesson",
        track_missing_next_event: true,
      },
      kindergarten: {
        title: "גני ילדים",
        kind: "lesson",
        supports_recurrence: true,
        uses_prepaid_credits: false,
        default_payment_terms: "end_of_month",
        track_missing_next_event: false,
      },
    };

    const ganCustomer = makeCustomer({ id: 10, products: ["kindergarten"] });
    const studentCustomer = makeCustomer({ id: 11, products: ["vocal_lesson"] });
    const creditCustomer = makeCustomer({ id: 12, products: ["kindergarten"], prepaid_lesson_credits: 2 });

    assert.equal(isStudentMissingNextLesson(ganCustomer, [], products, "2026-12-30"), false);
    assert.equal(isStudentMissingNextLesson(studentCustomer, [], products, "2026-12-30"), true);
    assert.equal(isStudentMissingNextLesson(creditCustomer, [], products, "2026-12-30"), true);
  });

  it("productSchema accepts valid capability fields and rejects invalid payment terms", () => {
    const valid = productSchema.parse({
      title: "גני ילדים",
      summary: "מפגש שבועי לגנים",
      email_subject: "גני ילדים – פרטים",
      email_body: "שלום",
      kind: "performance",
      supports_recurrence: true,
      uses_prepaid_credits: false,
      default_payment_terms: "end_of_month",
      default_reminder_before: false,
      default_reminder_after: true,
      track_missing_next_event: false,
    });
    assert.equal(valid.supports_recurrence, true);
    assert.equal(valid.default_payment_terms, "end_of_month");
    assert.equal(valid.track_missing_next_event, false);

    assert.throws(() =>
      productSchema.parse({
        title: "גני ילדים",
        summary: "מפגש שבועי לגנים",
        email_subject: "גני ילדים – פרטים",
        email_body: "שלום",
        default_payment_terms: "invalid_term",
      }),
    );
  });
});
