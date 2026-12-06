<?php
/**
 * phenoplayer.php - lets the PhenoPlayer Android app browse and stream your WD My Cloud over Wi-Fi.
 *
 * Install: copy this file into your NASFlow folder  \\MYCLOUD\Public\nasflow\
 * Then in PhenoPlayer: NAS (Wi-Fi) -> Add NAS -> 192.168.1.37
 * Test in a browser: http://192.168.1.37/nasflow/phenoplayer.php  (should say "ok": true)
 *
 * Read-only: it can list folders and send files, nothing else. Meant for your home network only.
 * Works on 32-bit NAS PHP too: files larger than 2 GB (4K movies) are measured and sent with the shell.
 */
error_reporting(0);
@set_time_limit(0);
@ini_set('zlib.output_compression', '0');

$ROOTS = array('/shares', '/mnt/HD/HD_a2', '/mnt/HD');
$ROOT = null;
foreach ($ROOTS as $r) { if (@is_dir($r)) { $ROOT = rtrim($r, '/'); break; } }

header('Access-Control-Allow-Origin: *');

function pp_json($data, $code = 200) {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data);
    exit;
}

if ($ROOT === null) pp_json(array('ok' => false, 'error' => 'No shares folder found on this NAS'), 500);

/** Turn "Public/Movies/a.mkv" into a full path, refusing "..". Symlinked shares are allowed on purpose. */
function pp_resolve($root, $p) {
    $p = str_replace('\\', '/', (string)$p);
    $parts = array();
    foreach (explode('/', $p) as $s) {
        if ($s === '' || $s === '.') continue;
        if ($s === '..' || strpos($s, "\0") !== false) pp_json(array('ok' => false, 'error' => 'Bad path'), 400);
        $parts[] = $s;
    }
    $rel = implode('/', $parts);
    return array($rel === '' ? $root : $root . '/' . $rel, $rel);
}

function pp_can_shell() {
    if (!function_exists('popen') || !function_exists('shell_exec')) return false;
    $off = array_map('trim', explode(',', (string)ini_get('disable_functions')));
    return !in_array('popen', $off) && !in_array('shell_exec', $off);
}

/** File size as a float (exact up to 9 PB), also beyond 2 GB on 32-bit PHP. */
function pp_size($f) {
    if (PHP_INT_SIZE >= 8) { $s = @filesize($f); return $s === false ? -1.0 : (float)$s; }
    if (pp_can_shell()) {
        $out = trim((string)@shell_exec('stat -c %s ' . escapeshellarg($f) . ' 2>/dev/null'));
        if ($out !== '' && ctype_digit($out)) return (float)$out;
        $out = trim((string)@shell_exec('wc -c < ' . escapeshellarg($f) . ' 2>/dev/null'));
        if ($out !== '' && ctype_digit($out)) return (float)$out;
    }
    $s = @filesize($f);
    if ($s === false) return -1.0;
    return $s < 0 ? (float)$s + 4294967296.0 : (float)$s;
}

function pp_num($x) { return sprintf('%.0f', $x); }

$MIME = array(
    'mp4' => 'video/mp4', 'm4v' => 'video/mp4', 'mkv' => 'video/x-matroska', 'webm' => 'video/webm',
    'mov' => 'video/quicktime', 'avi' => 'video/x-msvideo', 'ts' => 'video/mp2t', 'm2ts' => 'video/mp2t',
    'mts' => 'video/mp2t', 'wmv' => 'video/x-ms-wmv', 'flv' => 'video/x-flv', 'mpg' => 'video/mpeg',
    'mpeg' => 'video/mpeg', '3gp' => 'video/3gpp', 'vob' => 'video/mpeg', 'ogv' => 'video/ogg',
    'mp3' => 'audio/mpeg', 'm4a' => 'audio/mp4', 'aac' => 'audio/aac', 'flac' => 'audio/flac',
    'wav' => 'audio/wav', 'ogg' => 'audio/ogg', 'opus' => 'audio/ogg', 'wma' => 'audio/x-ms-wma',
    'srt' => 'text/plain; charset=utf-8', 'vtt' => 'text/vtt; charset=utf-8', 'ass' => 'text/plain; charset=utf-8',
    'ssa' => 'text/plain; charset=utf-8', 'm3u' => 'audio/x-mpegurl', 'm3u8' => 'audio/x-mpegurl',
);

$action = isset($_GET['action']) ? $_GET['action'] : 'ping';

if ($action === 'ping') {
    pp_json(array('ok' => true, 'app' => 'PhenoPlayer NAS', 'version' => 1, 'root' => $ROOT, 'bigfiles' => PHP_INT_SIZE >= 8 || pp_can_shell()));
}

if ($action === 'list') {
    list($full, $rel) = pp_resolve($ROOT, isset($_GET['path']) ? $_GET['path'] : '');
    if (!@is_dir($full)) pp_json(array('ok' => false, 'error' => 'Folder not found'), 404);
    $names = @scandir($full);
    if ($names === false) pp_json(array('ok' => false, 'error' => 'Cannot read folder'), 403);
    $items = array();
    foreach ($names as $n) {
        if ($n === '' || $n[0] === '.' || $n === '$RECYCLE.BIN' || $n === 'System Volume Information') continue;
        $f = $full . '/' . $n;
        $isDir = @is_dir($f);
        $items[] = array('name' => $n, 'path' => $rel === '' ? $n : $rel . '/' . $n, 'dir' => $isDir);
    }
    pp_json(array('ok' => true, 'path' => $rel, 'items' => $items));
}

if ($action === 'file') {
    list($full, $rel) = pp_resolve($ROOT, isset($_GET['path']) ? $_GET['path'] : '');
    if ($rel === '' || !@is_file($full)) { http_response_code(404); exit; }
    $size = pp_size($full);
    if ($size < 0) { http_response_code(403); exit; }
    $ext = strtolower(pathinfo($full, PATHINFO_EXTENSION));
    $type = isset($MIME[$ext]) ? $MIME[$ext] : 'application/octet-stream';

    $start = 0.0; $end = $size - 1;
    $partial = false;
    if (isset($_SERVER['HTTP_RANGE']) && preg_match('/bytes=(\d*)-(\d*)/', $_SERVER['HTTP_RANGE'], $m)) {
        if ($m[1] === '' && $m[2] !== '') { $start = max(0.0, $size - (float)$m[2]); }
        else {
            if ($m[1] !== '') $start = (float)$m[1];
            if ($m[2] !== '') $end = min((float)$m[2], $size - 1);
        }
        if ($start > $end || $start >= $size) {
            http_response_code(416);
            header('Content-Range: bytes */' . pp_num($size));
            exit;
        }
        $partial = true;
    }
    $len = $end - $start + 1;

    while (ob_get_level()) @ob_end_clean();
    http_response_code($partial ? 206 : 200);
    header('Content-Type: ' . $type);
    header('Accept-Ranges: bytes');
    header('Content-Length: ' . pp_num($len));
    if ($partial) header('Content-Range: bytes ' . pp_num($start) . '-' . pp_num($end) . '/' . pp_num($size));
    header('Cache-Control: no-cache');
    if ($_SERVER['REQUEST_METHOD'] === 'HEAD') exit;

    $big = PHP_INT_SIZE < 8 && ($size >= 2147483647.0);
    if ($big && pp_can_shell()) {
        // 32-bit PHP cannot seek past 2 GB: let the shell skip and count the bytes.
        $cmd = 'tail -c +' . pp_num($start + 1) . ' ' . escapeshellarg($full) . ' | head -c ' . pp_num($len);
        $h = @popen($cmd, 'r');
    } else {
        $h = @fopen($full, 'rb');
        if ($h && $start > 0) @fseek($h, (int)$start);
    }
    if (!$h) exit;
    $left = $len;
    while ($left > 0 && !feof($h) && !connection_aborted()) {
        $chunk = @fread($h, (int)min(262144, $left));
        if ($chunk === false || $chunk === '') break;
        echo $chunk;
        $left -= strlen($chunk);
        @flush();
    }
    if ($big) @pclose($h); else @fclose($h);
    exit;
}

pp_json(array('ok' => false, 'error' => 'Unknown action'), 400);
