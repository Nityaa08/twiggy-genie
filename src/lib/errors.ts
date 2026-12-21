export type ErrorCode =
  | "NOT_FOUND"
  | "RESTAURANT_CLOSED"
  | "OUT_OF_DELIVERY_AREA"
  | "ALLERGEN_CONFLICT"
  | "DIET_CONFLICT"
  | "CART_HAS_OTHER_RESTAURANT"
  | "CART_EMPTY"
  | "INVALID_QUANTITY"
  | "CONFIRMATION_REQUIRED"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_USED"
  | "CART_CHANGED"
  | "HIGH_VALUE_CONFIRMATION_REQUIRED"
  | "USER_CONFIRMATION_REQUIRED"
  | "CANNOT_CANCEL"
  | "BAD_REQUEST";

/** An expected, user-facing failure. Tools return these as structured errors, never as crashes. */
export class ToolError extends Error {
  constructor(public code: ErrorCode, message: string, public details?: Record<string, unknown>) {
    super(message);
  }
}
