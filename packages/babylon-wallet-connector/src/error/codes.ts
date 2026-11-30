export const ERROR_CODES = {
  // ===== General/Common Errors =====
  UNKNOWN_ERROR: "UNKNOWN_ERROR", // Fallback
  INVALID_PARAMS: "INVALID_PARAMS", // Validation error
  CONNECTION_FAILED: "CONNECTION_FAILED", // Connection error
  METHOD_NOT_IMPLEMENTED: "METHOD_NOT_IMPLEMENTED", // Unimplemented feature
  MAX_ITERATION_EXCEEDED: "MAX_ITERATION_EXCEEDED", // Exceeded allowed iterations

  // ===== Wallet Extension/Provider =====
  EXTENSION_NOT_FOUND: "EXTENSION_NOT_FOUND", // Extension missing
  EXTENSION_CONTEXT_INVALIDATED: "EXTENSION_CONTEXT_INVALIDATED", // Context invalidated
  CONNECTION_REJECTED: "CONNECTION_REJECTED", // User rejected
  CONNECTION_CANCELED: "CONNECTION_CANCELED", // User canceled
  APPROVAL_PENDING: "APPROVAL_PENDING", // Wallet already has an approval open; it refused this request and left that one in place
  CHAIN_ID_NOT_INITIALIZED: "CHAIN_ID_NOT_INITIALIZED", // Chain ID missing
  RPC_URL_NOT_INITIALIZED: "RPC_URL_NOT_INITIALIZED", // RPC URL missing
  FAILED_TO_ADD_CHAIN: "FAILED_TO_ADD_CHAIN", // Add chain failed
  FAILED_TO_GET_KEY: "FAILED_TO_GET_KEY", // Key fetch failed
  WALLET_INITIALIZATION_FAILED: "WALLET_INITIALIZATION_FAILED", // Wallet initialization failed
  WALLET_NOT_CONNECTED: "WALLET_NOT_CONNECTED", // Not connected
  INCOMPATIBLE_WALLET_VERSION: "INCOMPATIBLE_WALLET_VERSION", // Version mismatch
  WALLET_METHOD_NOT_SUPPORTED: "WALLET_METHOD_NOT_SUPPORTED", // Wallet does not implement a required method
  WALLET_ACCOUNT_NOT_SUPPORTED: "WALLET_ACCOUNT_NOT_SUPPORTED", // Selected wallet account cannot do the action
  WALLET_ACCOUNT_CHANGED: "WALLET_ACCOUNT_CHANGED", // Selected wallet account or network changed while a call was in flight
  NETWORK_NOT_ENABLED_IN_WALLET: "NETWORK_NOT_ENABLED_IN_WALLET", // Network not enabled
  WALLET_CONFIG_REQUIRED: "WALLET_CONFIG_REQUIRED", // Wallet configuration required
  SHARED_SESSION_DISCONNECT_REFUSED: "SHARED_SESSION_DISCONNECT_REFUSED", // Disconnecting one chain would also disconnect another

  // ===== Bitcoin/PSBT/Address =====
  INVALID_PUBLIC_KEY: "INVALID_PUBLIC_KEY", // Invalid public key
  ADDRESS_GENERATION_FAILED: "ADDRESS_GENERATION_FAILED", // Address generation failed
  UNSUPPORTED_NETWORK: "UNSUPPORTED_NETWORK", // Network unsupported
  INVALID_ADDRESS_PREFIX: "INVALID_ADDRESS_PREFIX", // Address prefix invalid
  MISSING_PSBT_HEX: "MISSING_PSBT_HEX", // PSBT hex missing
  PSBT_HEX_REQUIRED: "PSBT_HEX_REQUIRED", // PSBT hex required
  PSBTS_HEXES_REQUIRED: "PSBTS_HEXES_REQUIRED", // Multiple PSBT hexes required
  SIGNATURE_EXTRACT_ERROR: "SIGNATURE_EXTRACT_ERROR", // Signature extraction failed
  GENERATION_ERROR: "GENERATION_ERROR", // General generation error
  ADDRESS_NOT_FOUND: "ADDRESS_NOT_FOUND", // Address not found
  PUBLIC_KEY_NOT_FOUND: "PUBLIC_KEY_NOT_FOUND", // Public key not found
  EMPTY_WITNESS_STACK: "EMPTY_WITNESS_STACK", // Witness stack is empty

  // ===== QR/Hardware Wallet =====
  QR_READ_ERROR: "QR_READ_ERROR", // QR read failed
  QR_SCAN_ERROR: "QR_SCAN_ERROR", // QR scan failed
  DEVICE_CEREMONY_INVALID: "DEVICE_CEREMONY_INVALID", // Device ceremony state unusable — restart from derivation
  DEVICE_LOCKED: "DEVICE_LOCKED", // Hardware device is PIN-locked
  DEVICE_BUSY: "DEVICE_BUSY", // Device still finishing a previous command; the app never saw this one
  DEVICE_WRONG_APP: "DEVICE_WRONG_APP", // Wrong app open on the hardware device
  DEVICE_DISCONNECTED: "DEVICE_DISCONNECTED", // Hardware device session lost — reconnect from a user gesture

  // ===== Inscriptions/Network =====
  INSCRIPTIONS_UNSUPPORTED_NETWORK: "INSCRIPTIONS_UNSUPPORTED_NETWORK", // Inscriptions unsupported
  INSCRIPTION_FETCH_ERROR: "INSCRIPTION_FETCH_ERROR", // Inscription fetch failed
};
