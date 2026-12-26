#!/usr/bin/env python3
"""OpenReview API download and separate OS-protected credential storage."""
import argparse
from contextlib import contextmanager
import errno
import getpass
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import parse_qs, urlsplit

SERVICE = 'get-paper-openreview'
ACCOUNT = 'credentials'
OPENREVIEW_V2 = 'https://api2.openreview.net'
OPENREVIEW_V1 = 'https://api.openreview.net'
BATCH_DELAY = 2.5
CONF_DIR = Path(os.environ.get('XDG_CONFIG_HOME', Path.home() / '.config')) / 'get-paper'
DPAPI_FILE = CONF_DIR / 'openreview-credentials.bin'
VENV_DIR = CONF_DIR / 'openreview-venv'


def paper_id(url):
    p = urlsplit(url)
    if (p.scheme != 'https' or p.hostname not in ('openreview.net', 'www.openreview.net')
            or p.port or p.username or p.password or p.path not in ('/forum', '/pdf')):
        raise ValueError('Expected an OpenReview forum or PDF URL')
    ids = parse_qs(p.query, keep_blank_values=True).get('id', [])
    if len(ids) != 1 or not re.fullmatch(r'[A-Za-z0-9_-]+', ids[0]):
        raise ValueError('OpenReview URL must contain exactly one valid id')
    return ids[0]


def run_secret(cmd, data=None):
    return subprocess.run(cmd, input=data, text=True, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=True).stdout


def dpapi(data, encrypt):
    action = 'Protect' if encrypt else 'Unprotect'
    script = ("Add-Type -AssemblyName System.Security; "
              "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); "
              f"$d=[Security.Cryptography.ProtectedData]::{action}($b,$null,"
              "[Security.Cryptography.DataProtectionScope]::CurrentUser); "
              "[Console]::Out.Write([Convert]::ToBase64String($d))")
    import base64
    result = run_secret(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script],
                        base64.b64encode(data).decode('ascii'))
    return base64.b64decode(result)


def save_credentials(username, password):
    data = json.dumps({'username': username, 'password': password}, ensure_ascii=True)
    if sys.platform == 'darwin':
        # Feed security an ASCII command via stdin so secrets never enter argv.
        command = f'add-generic-password -s {SERVICE} -a {ACCOUNT} -U -X {data.encode().hex()}'
        run_secret(['security', '-q', '-i'], command + '\n')
        # Interactive security may exit successfully even when a command failed.
        if json.loads(run_secret(['security', 'find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'])) != json.loads(data):
            raise RuntimeError('Could not verify saved OpenReview credentials')
    elif sys.platform.startswith('linux'):
        run_secret(['secret-tool', 'store', '--label=get-paper OpenReview', 'service', SERVICE, 'account', ACCOUNT], data)
    elif sys.platform == 'win32':
        protected = dpapi(data.encode('utf-8'), True)
        CONF_DIR.mkdir(parents=True, exist_ok=True)
        DPAPI_FILE.write_bytes(protected)
    else:
        raise RuntimeError('Unsupported OS: configure a system credential store')


def load_credentials():
    try:
        if sys.platform == 'darwin':
            data = run_secret(['security', 'find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'])
        elif sys.platform.startswith('linux'):
            data = run_secret(['secret-tool', 'lookup', 'service', SERVICE, 'account', ACCOUNT])
        elif sys.platform == 'win32':
            data = dpapi(DPAPI_FILE.read_bytes(), False).decode('utf-8')
        else:
            raise RuntimeError('Unsupported OS')
        result = json.loads(data)
        if not isinstance(result, dict) or not all(isinstance(result.get(k), str) and result[k] for k in ('username', 'password')):
            raise ValueError('empty credentials')
        return {key: result[key] for key in ('username', 'password')}
    except (OSError, subprocess.CalledProcessError, ValueError, KeyError, TypeError):
        raise RuntimeError('OpenReview credentials unavailable; run setup.sh --openreview (Windows: setup.ps1 -OpenReview)') from None


@contextmanager
def install_lock():
    """Serialize creation and repair of the shared environment across clients."""
    CONF_DIR.mkdir(parents=True, exist_ok=True)
    with (CONF_DIR / 'openreview-install.lock').open('a+b') as lock:
        if os.name == 'nt':
            import msvcrt
        else:
            import fcntl
        deadline = time.monotonic() + 510
        while True:
            try:
                if os.name == 'nt':
                    lock.seek(0)
                    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError as exc:
                if exc.errno not in (errno.EACCES, errno.EAGAIN):
                    raise
                if time.monotonic() >= deadline:
                    raise RuntimeError('OpenReview 客户端仍在安装，请稍后重试') from None
                time.sleep(0.2)
        yield


CLIENT_PROBE = 'from openreview import Client; from openreview.api import OpenReviewClient'


def ensure_client():
    """Reuse an importable client, otherwise bootstrap the shared Python environment."""
    try:
        import openreview
        if callable(openreview.Client) and callable(openreview.api.OpenReviewClient):
            return openreview
    except (ImportError, AttributeError):
        pass
    if Path(sys.prefix).resolve() == VENV_DIR.resolve():
        raise RuntimeError('OpenReview 共享环境中的客户端无法加载，请重新运行下载入口修复')
    python = VENV_DIR / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')

    def usable():
        return python.is_file() and subprocess.run(
            [str(python), '-I', '-c', CLIENT_PROBE],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30
        ).returncode == 0

    try:
        with install_lock():
            if not usable():
                print('正在准备 OpenReview 官方客户端（仅首次使用或修复时需要）…', file=sys.stderr)
                subprocess.run([sys.executable, '-I', '-m', 'venv', str(VENV_DIR)], check=True, timeout=180)
                subprocess.run([str(python), '-I', '-m', 'pip', 'install', '--disable-pip-version-check',
                                '--upgrade', 'openreview-py'], check=True, timeout=300)
                if not usable():
                    raise RuntimeError('OpenReview 客户端安装后仍无法加载')
        completed = subprocess.run([str(python), '-I', str(Path(__file__).resolve()), *sys.argv[1:]])
        raise SystemExit(completed.returncode)
    except (OSError, subprocess.SubprocessError):
        raise RuntimeError('OpenReview 客户端自动安装失败，请检查 Python 的 venv/pip 和网络后重试') from None


def download(url, output):
    note = paper_id(url)
    creds = load_credentials()
    openreview = ensure_client()
    try:
        client = openreview.api.OpenReviewClient(baseurl=OPENREVIEW_V2, **creds)
        try:
            pdf = client.get_pdf(note)
        except openreview.OpenReviewException as exc:
            error = exc.args[0] if exc.args else None
            if not isinstance(error, dict) or error.get('status') != 404:
                raise
            # Old venues may use API v1. Reuse the authenticated token.
            legacy = openreview.Client(baseurl=OPENREVIEW_V1, token=client.token)
            pdf = legacy.get_pdf(note)
    except Exception as exc:
        detail = exc.args[0] if exc.args else None
        status = detail.get('status') if isinstance(detail, dict) else None
        if status == 429:
            raise RuntimeError('OpenReview rate limit reached; wait before retrying') from None
        if status in (401, 403):
            raise RuntimeError('OpenReview authentication or paper access denied; check account and permissions') from None
        if status == 404:
            raise RuntimeError('OpenReview paper or PDF not found in API v1/v2') from None
        raise RuntimeError('OpenReview API request failed; check credentials, network, account permissions, and disable Multi-Factor Authentication (MFA) in OpenReview account settings') from None
    if not isinstance(pdf, bytes) or not pdf.startswith(b'%PDF-'):
        raise RuntimeError('OpenReview API did not return a PDF')
    Path(output).write_bytes(pdf)


class BatchRateLimited(Exception):
    def __init__(self, retry_after):
        self.retry_after = retry_after


def batch_notes(list_path):
    notes = {}
    for line_number, line in enumerate(Path(list_path).read_text(encoding='utf-8-sig').splitlines(), 1):
        url = line.strip()
        if not url or url.startswith('#'):
            continue
        try:
            note = paper_id(url)
        except ValueError as exc:
            raise ValueError(f'Invalid OpenReview URL on line {line_number}: {exc}') from None
        key = note.casefold()
        if key in notes and notes[key] != note:
            raise ValueError(f'OpenReview IDs on line {line_number} would collide on a case-insensitive filesystem')
        notes[key] = note
    if not notes:
        raise ValueError('The OpenReview URL list is empty')
    return list(notes.values())


def verify_batch_pdf(path, pdftotext):
    with path.open('rb') as pdf:
        if pdf.read(5) != b'%PDF-':
            raise ValueError('response is not a PDF')
    if subprocess.run([pdftotext, str(path), '-'], stdout=subprocess.DEVNULL,
                      stderr=subprocess.DEVNULL, timeout=60).returncode:
        raise ValueError('PDF validation failed')


def atomic_batch_write(path, data, pdftotext=None):
    fd, name = tempfile.mkstemp(dir=path.parent, suffix='.tmp')
    temporary = Path(name)
    try:
        with os.fdopen(fd, 'wb') as output:
            output.write(data)
        if pdftotext:
            verify_batch_pdf(temporary, pdftotext)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def batch_download(list_path, output_dir):
    notes = batch_notes(list_path)
    pdftotext = shutil.which('pdftotext')
    if not pdftotext:
        raise RuntimeError('OpenReview batch downloads require pdftotext to validate PDFs')
    output_dir = Path(output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    progress_path = output_dir / 'openreview-progress.json'
    items = [{'id': note, 'file': f'openreview-{note}.pdf', 'status': 'pending'} for note in notes]

    def save_progress(rate_limit=None):
        progress = {'items': items}
        if rate_limit is not None:
            progress['rate_limit'] = rate_limit
        atomic_batch_write(progress_path, (json.dumps(progress, indent=2) + '\n').encode('utf-8'))

    for item in items:
        path = output_dir / item['file']
        if path.exists():
            try:
                verify_batch_pdf(path, pdftotext)
            except (ValueError, OSError, subprocess.TimeoutExpired):
                continue
            item['status'] = 'cached'

    pending = [item for item in items if item['status'] == 'pending']
    save_progress()
    if not pending:
        print(f'All {len(items)} PDFs already validated. Progress: {progress_path}')
        return 0

    creds = load_credentials()
    openreview = ensure_client()
    try:
        client = openreview.api.OpenReviewClient(baseurl=OPENREVIEW_V2, **creds)
    except Exception as exc:
        detail = exc.args[0] if exc.args else None
        if isinstance(detail, dict) and detail.get('status') == 429:
            save_progress({'phase': 'login'})
            print(f'OpenReview login returned 429. Progress: {progress_path}', file=sys.stderr)
            return 2
        raise RuntimeError('OpenReview login failed; check credentials, network, and disable Multi-Factor Authentication (MFA) in OpenReview account settings') from None

    # Read HTTP status directly and disable the SDK's automatic PDF retries.
    # Both API versions use the same authenticated session and Bearer token.
    with client.session as session:
        for base_url in (OPENREVIEW_V2, OPENREVIEW_V1):
            adapter = session.get_adapter(base_url)
            adapter.max_retries = adapter.max_retries.new(total=0)

        next_request = 0

        def fetch_pdf(base_url, note):
            nonlocal next_request
            remaining = next_request - time.monotonic()
            if remaining > 0:
                time.sleep(remaining)
            headers = {**client.headers, 'Accept': 'application/pdf'}
            try:
                with session.get(f'{base_url}/pdf', params={'id': note}, headers=headers,
                                 timeout=(20, 120)) as response:
                    if response.status_code == 429:
                        retry_after = response.headers.get('Retry-After')
                        raise BatchRateLimited(retry_after)
                    if response.status_code == 404:
                        return None
                    if response.status_code != 200:
                        raise ValueError(f'HTTP {response.status_code}')
                    return response.content
            except OSError as exc:
                raise ValueError(f'request failed ({type(exc).__name__})') from None
            finally:
                next_request = time.monotonic() + BATCH_DELAY

        for item in pending:
            note = item['id']
            try:
                data = fetch_pdf(OPENREVIEW_V2, note)
                if data is None:
                    data = fetch_pdf(OPENREVIEW_V1, note)
                if data is None:
                    raise ValueError('PDF not found in API v1/v2')
                atomic_batch_write(output_dir / item['file'], data, pdftotext)
            except BatchRateLimited as exc:
                item['status'] = 'rate_limited'
                save_progress({'id': note, 'retry_after': exc.retry_after})
                print(f'OpenReview returned 429 for {note}. Progress: {progress_path}', file=sys.stderr)
                return 2
            except (ValueError, OSError, subprocess.TimeoutExpired) as exc:
                item.update(status='failed', error=str(exc))
                print(f'Failed {note}: {exc}', file=sys.stderr)
            else:
                item['status'] = 'downloaded'
                print(f"Verified {item['file']}", flush=True)
            save_progress()

    verified = sum(item['status'] in ('cached', 'downloaded') for item in items)
    print(f'Validated {verified}/{len(items)} PDFs. Progress: {progress_path}')
    return 0 if verified == len(items) else 2


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='command', required=True)
    sub.add_parser('status', help='check credentials without installing or contacting OpenReview')
    sub.add_parser('setup', help='save OpenReview credentials in the system credential store')
    fetch = sub.add_parser('download')
    fetch.add_argument('url')
    fetch.add_argument('output')
    batch = sub.add_parser('batch', help='download a list of OpenReview URLs with one login')
    batch.add_argument('url_list', help='UTF-8 text file with one OpenReview URL per line')
    batch.add_argument('output_dir')
    args = parser.parse_args()
    if args.command == 'status':
        try:
            load_credentials()
        except RuntimeError:
            print('未配置或无法读取')
            return 1
        print('已配置')
    elif args.command == 'setup':
        if not sys.stdin.isatty():
            raise RuntimeError('Credential setup requires an interactive terminal')
        print('Note: Automated OpenReview API login does not support Multi-Factor Authentication (MFA). Please disable MFA in your OpenReview account settings first.', file=sys.stderr)
        username = input('OpenReview email: ').strip()
        password = getpass.getpass('OpenReview password: ')
        if not username or not password:
            raise RuntimeError('Email and password are required')
        save_credentials(username, password)
        print('OpenReview credentials saved in the system credential store')
    elif args.command == 'batch':
        return batch_download(args.url_list, args.output_dir)
    else:
        download(args.url, args.output)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (RuntimeError, ValueError, OSError, subprocess.CalledProcessError) as exc:
        message = '系统凭据存储不可用' if isinstance(exc, subprocess.CalledProcessError) else str(exc)
        print(f'OPENREVIEW_ERROR: {message}', file=sys.stderr)
        sys.exit(2)
