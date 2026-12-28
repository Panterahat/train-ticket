<?php
declare(strict_types=1);

/**
 * BD Rail Matrix — Same-origin PHP proxy for SiteGround / cPanel hosting.
 *
 * Strictly allowlists only the two Bangladesh Railway (Shohoz) endpoints used
 * by the dashboard, never logs or stores session headers, and forwards upstream
 * HTTP status codes (including 401/403/429) and Retry-After headers verbatim.
 */

const UPSTREAM_ORIGIN = 'https://railspaapi.shohoz.com';
const OFFICIAL_PORTAL_ORIGIN = 'https://eticket.railway.gov.bd';
const MAX_POST_BODY_BYTES = 8192;
const REQUEST_TIMEOUT_SECONDS = 15;

const ALLOWED_ENDPOINTS = [
    'v1.0/web/bookings/search-trips-v2' => 'GET',
    'v1.0/web/train-routes' => 'POST',
];

const ALLOWED_QUERY_PARAMS = [
    'from_city',
    'to_city',
    'date_of_journey',
    'seat_class',
];

function sendJsonError(int $statusCode, string $message): void
{
    http_response_code($statusCode);
    header('Content-Type: application/json; charset=utf-8');
    header('X-Content-Type-Options: nosniff');
    header('Cache-Control: no-store');
    echo json_encode(['error' => $message], JSON_UNESCAPED_SLASHES);
    exit;
}

function getRequestHeaderMap(): array
{
    $normalized = [];

    if (function_exists('getallheaders')) {
        $rawHeaders = getallheaders();
        if (is_array($rawHeaders)) {
            foreach ($rawHeaders as $name => $value) {
                $normalized[strtolower((string) $name)] = trim((string) $value);
            }
        }
    }

    // Apache/FastCGI fallback when Authorization is forwarded via .htaccess
    if (empty($normalized['authorization'])) {
        $authFallback = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
        if ($authFallback !== '') {
            $normalized['authorization'] = trim((string) $authFallback);
        }
    }
    if (empty($normalized['x-device-key']) && isset($_SERVER['HTTP_X_DEVICE_KEY'])) {
        $normalized['x-device-key'] = trim((string) $_SERVER['HTTP_X_DEVICE_KEY']);
    }
    if (empty($normalized['x-device-id']) && isset($_SERVER['HTTP_X_DEVICE_ID'])) {
        $normalized['x-device-id'] = trim((string) $_SERVER['HTTP_X_DEVICE_ID']);
    }

    return $normalized;
}

function isSameHostOrigin(string $originHeader): bool
{
    $host = strtolower(trim((string) ($_SERVER['HTTP_HOST'] ?? '')));
    if ($host === '') {
        return false;
    }

    $parsedHost = strtolower((string) parse_url($originHeader, PHP_URL_HOST));
    $parsedPort = parse_url($originHeader, PHP_URL_PORT);
    $originHostPort = $parsedPort !== null ? $parsedHost . ':' . $parsedPort : $parsedHost;

    $serverHostOnly = strtolower((string) preg_replace('/:\d+$/', '', $host));
    return $parsedHost !== '' && ($originHostPort === $host || $parsedHost === $serverHostOnly);
}

header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');

// Reject cross-origin requests from other websites
$requestOrigin = trim((string) ($_SERVER['HTTP_ORIGIN'] ?? ''));
if ($requestOrigin !== '' && !isSameHostOrigin($requestOrigin)) {
    sendJsonError(403, 'Cross-origin proxy requests are not allowed.');
}

// Resolve allowlisted endpoint path
$rawPath = trim((string) ($_GET['path'] ?? ''), '/');
if (!array_key_exists($rawPath, ALLOWED_ENDPOINTS)) {
    sendJsonError(404, 'Endpoint not allowed.');
}

$expectedMethod = ALLOWED_ENDPOINTS[$rawPath];
$actualMethod = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
if ($actualMethod !== $expectedMethod) {
    header('Allow: ' . $expectedMethod);
    sendJsonError(405, 'Method not allowed for this endpoint.');
}

if (!function_exists('curl_init')) {
    sendJsonError(500, 'PHP cURL extension is required on this server.');
}

// Build safe upstream URL using strictly allowlisted query parameters
$targetUrl = UPSTREAM_ORIGIN . '/' . $rawPath;
if ($expectedMethod === 'GET') {
    $safeQuery = [];
    foreach (ALLOWED_QUERY_PARAMS as $param) {
        if (isset($_GET[$param]) && is_string($_GET[$param])) {
            $safeQuery[$param] = trim($_GET[$param]);
        }
    }
    if ($safeQuery !== []) {
        $targetUrl .= '?' . http_build_query($safeQuery, '', '&', PHP_QUERY_RFC3986);
    }
}

// Build clean upstream headers (strip control characters to prevent header injection)
$incomingHeaders = getRequestHeaderMap();
$outgoingHeaders = [
    'Accept: application/json',
    'Origin: ' . OFFICIAL_PORTAL_ORIGIN,
    'Referer: ' . OFFICIAL_PORTAL_ORIGIN . '/',
];

foreach (['authorization' => 'Authorization', 'x-device-key' => 'x-device-key', 'x-device-id' => 'x-device-id'] as $lowerKey => $canonicalName) {
    $val = $incomingHeaders[$lowerKey] ?? '';
    if ($val !== '' && !preg_match('/[\r\n\0]/', $val)) {
        $outgoingHeaders[] = $canonicalName . ': ' . $val;
    }
}

$ch = curl_init($targetUrl);
if ($ch === false) {
    sendJsonError(500, 'Failed to initialize upstream request.');
}

$retryAfterHeader = null;
$upstreamContentType = 'application/json; charset=utf-8';

curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_SSL_VERIFYPEER => true,
    CURLOPT_SSL_VERIFYHOST => 2,
    CURLOPT_CONNECTTIMEOUT => 10,
    CURLOPT_TIMEOUT => REQUEST_TIMEOUT_SECONDS,
    CURLOPT_ENCODING => '',
    CURLOPT_HTTPHEADER => $outgoingHeaders,
    CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$retryAfterHeader, &$upstreamContentType): int {
        $len = strlen($headerLine);
        $parts = explode(':', $headerLine, 2);
        if (count($parts) === 2) {
            $name = strtolower(trim($parts[0]));
            $value = trim($parts[1]);
            if ($name === 'retry-after' && $value !== '' && !preg_match('/[\r\n\0]/', $value)) {
                $retryAfterHeader = $value;
            } elseif ($name === 'content-type' && $value !== '' && !preg_match('/[\r\n\0]/', $value)) {
                $upstreamContentType = $value;
            }
        }
        return $len;
    },
]);

if ($expectedMethod === 'POST') {
    $rawBody = file_get_contents('php://input', false, null, 0, MAX_POST_BODY_BYTES + 1);
    if ($rawBody === false || strlen($rawBody) > MAX_POST_BODY_BYTES) {
        curl_close($ch);
        sendJsonError(413, 'Request payload too large.');
    }

    $outgoingHeaders[] = 'Content-Type: application/json';
    curl_setopt($ch, CURLOPT_POST, true);
    curl_setopt($ch, CURLOPT_POSTFIELDS, $rawBody);
    curl_setopt($ch, CURLOPT_HTTPHEADER, $outgoingHeaders);
}

$responseBody = curl_exec($ch);
$curlError = curl_error($ch);
$statusCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);

if ($responseBody === false || $statusCode <= 0) {
    sendJsonError(502, $curlError !== '' ? 'Upstream request failed: ' . $curlError : 'Upstream request failed.');
}

http_response_code($statusCode);
header('Content-Type: ' . $upstreamContentType);
if ($retryAfterHeader !== null) {
    header('Retry-After: ' . $retryAfterHeader);
}

echo $responseBody;
