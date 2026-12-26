"""Gmail over IMAP/SMTP with a Google *app password* (never your real password).

* Reading uses BODY.PEEK, so checking your mail doesn't mark anything as read.
* Drafts are saved into your Gmail Drafts folder. Saving a draft is safe.
* SENDING only ever happens through the approval gate, after an explicit "yes".

Make an app password: Google Account > Security > 2-Step Verification >
App passwords. Put it in .env as GMAIL_APP_PASSWORD.
"""

from __future__ import annotations

import email
import email.utils
import imaplib
import re
import smtplib
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from email.header import decode_header, make_header
from email.message import EmailMessage, Message
from typing import Callable

IMAP_HOST = "imap.gmail.com"
SMTP_HOST = "smtp.gmail.com"
DRAFTS = '"[Gmail]/Drafts"'


@dataclass
class Mail:
    uid: str
    sender_name: str
    sender: str
    subject: str
    date: datetime | None
    snippet: str
    message_id: str

    def age_days(self, now: datetime) -> float:
        if not self.date:
            return 0.0
        return (now - self.date).total_seconds() / 86400


def _decode(value: str | None) -> str:
    if not value:
        return ""
    try:
        return str(make_header(decode_header(value)))
    except Exception:  # pragma: no cover
        return value


def _body_text(msg: Message) -> str:
    if msg.is_multipart():
        for part in msg.walk():
            if part.get_content_type() == "text/plain" and not part.get_filename():
                payload = part.get_payload(decode=True) or b""
                return payload.decode(part.get_content_charset() or "utf-8", errors="ignore")
        for part in msg.walk():
            if part.get_content_type() == "text/html":
                payload = part.get_payload(decode=True) or b""
                html = payload.decode(part.get_content_charset() or "utf-8", errors="ignore")
                return re.sub(r"<[^>]+>", " ", html)
        return ""
    payload = msg.get_payload(decode=True) or b""
    return payload.decode(msg.get_content_charset() or "utf-8", errors="ignore")


def _one_line(value: str) -> str:
    """Header values can't contain line breaks (a strange email could have them)."""
    return re.sub(r"[\r\n]+", " ", value or "").strip()


def parse_mail(uid: str, raw: bytes) -> Mail:
    msg = email.message_from_bytes(raw)
    name, addr = email.utils.parseaddr(_decode(msg.get("From")))
    try:
        when = email.utils.parsedate_to_datetime(msg.get("Date", ""))
        if when and when.tzinfo is None:
            when = when.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        when = None
    text = re.sub(r"\s+", " ", _body_text(msg)).strip()
    return Mail(uid, name or addr, addr, _decode(msg.get("Subject")) or "(no subject)", when,
                text[:500], msg.get("Message-ID", ""))


class Gmail:
    def __init__(self, address: str, app_password: str,
                 imap_factory: Callable[[], imaplib.IMAP4] | None = None,
                 smtp_factory: Callable[[], smtplib.SMTP] | None = None) -> None:
        self.address = address
        self._password = app_password
        self._imap_factory = imap_factory or (lambda: imaplib.IMAP4_SSL(IMAP_HOST, 993, timeout=15))
        self._smtp_factory = smtp_factory or (lambda: smtplib.SMTP_SSL(SMTP_HOST, 465, timeout=15))

    def __repr__(self) -> str:  # never show the password
        return f"Gmail({self.address!r})"

    def _imap(self) -> imaplib.IMAP4:
        conn = self._imap_factory()
        conn.login(self.address, self._password)
        return conn

    def unread(self, limit: int = 5) -> list[Mail]:
        """Newest unread emails in the inbox, without marking them read."""
        conn = self._imap()
        try:
            conn.select("INBOX", readonly=True)
            typ, data = conn.uid("search", None, "UNSEEN")
            if typ != "OK":
                return []
            uids = (data[0] or b"").split()[-limit:]
            out: list[Mail] = []
            for uid in reversed(uids):
                typ, msg_data = conn.uid("fetch", uid, "(BODY.PEEK[])")
                if typ == "OK" and msg_data and isinstance(msg_data[0], tuple):
                    out.append(parse_mail(uid.decode(), msg_data[0][1]))
            return out
        finally:
            try:
                conn.logout()
            except Exception:  # pragma: no cover
                pass

    def build_reply(self, original: Mail, body: str) -> EmailMessage:
        msg = EmailMessage()
        msg["From"] = self.address
        msg["To"] = _one_line(original.sender)
        subj = _one_line(original.subject)
        msg["Subject"] = subj if subj.lower().startswith("re:") else f"Re: {subj}"
        if original.message_id:
            msg["In-Reply-To"] = _one_line(original.message_id)
            msg["References"] = _one_line(original.message_id)
        msg["Date"] = email.utils.formatdate(localtime=True)
        msg.set_content(body)
        return msg

    def save_draft(self, msg: EmailMessage) -> None:
        conn = self._imap()
        try:
            conn.append(DRAFTS, "(\\Draft)", imaplib.Time2Internaldate(time.time()),
                        msg.as_bytes())
        finally:
            try:
                conn.logout()
            except Exception:  # pragma: no cover
                pass

    def send(self, msg: EmailMessage) -> None:
        """Only call this from the approval gate."""
        smtp = self._smtp_factory()
        try:
            smtp.login(self.address, self._password)
            smtp.send_message(msg)
        finally:
            try:
                smtp.quit()
            except Exception:  # pragma: no cover
                pass
