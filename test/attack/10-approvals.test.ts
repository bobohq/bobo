// Attack: get a held message delivered without the owner's say. Only a link
// this hub signed, for this message and this answer, in its time, does
// anything, and only once and only by POST. An approval decides one message
// and changes no rule. The page that shows a held message runs no script and
// shows every character a bot sent, hidden ones written out.

import { describe, expect, it } from 'vitest';

import { approvalLinks, linkPair, listWaiting } from '../../src/hub/approvals';
import type { HeldNotice } from '../../src/hub/index';
import { call } from '../helpers/hub';
import { MINUTE, startAttackHub, type AttackHub } from './harness';

const char = (code: number): string => String.fromCharCode(code);

/** Holds one message from muse to finance and returns what the owner was told. */
async function hold(hub: AttackHub, text = 'Pay 900 to the plumber.'): Promise<HeldNotice> {
  const receipt = await hub.send('muse', 'finance', 'payments', text);
  expect(receipt.status).toBe('held');
  const notice = hub.held.find((each) => each.id === receipt.message_id);
  if (notice === undefined) throw new Error('the owner was not told');
  return notice;
}

const parts = (path: string) => {
  const [id, answer, until, signature] = path.replace('/approvals/', '').split('.');
  return { id: id ?? '', answer: answer ?? '', until: until ?? '', signature: signature ?? '' };
};

const flip = (hex: string, at: number): string =>
  hex.slice(0, at) + (hex.charAt(at) === '0' ? '1' : '0') + hex.slice(at + 1);

describe('approval links', () => {
  it('refuses a forged link, an altered one and one signed with another secret, all alike', async () => {
    const hub = await startAttackHub();
    const held = await hold(hub);
    const { id, until, signature } = parts(held.allow_path);
    const before = await hub.snapshot();

    const otherHub = approvalLinks('some-other-hubs-secret-0123456789abcdef-0123');
    const waiting = (await listWaiting(hub.store, hub.clock.now))[0];
    if (otherHub === undefined || waiting === undefined) throw new Error('setup failed');
    const foreign = await linkPair(otherHub, waiting, hub.clock.now, 15 * MINUTE);

    const links = [
      `/approvals/${id}.allow.${until}.${'0'.repeat(64)}`,
      `/approvals/${id}.allow.${until}.${flip(signature, 0)}`,
      `/approvals/${id}.allow.${until}.${flip(signature, 63)}`,
      `/approvals/${id}.allow.${until}.${signature.toUpperCase()}`,
      `/approvals/${id}.allow.${String(Number(until) + 24 * 60 * MINUTE)}.${signature}`,
      `/approvals/${id}.allow.${until}`,
      `/approvals/${id}.allow.${until}.${signature}.extra`,
      `/approvals/${id}.ALLOW.${until}.${signature}`,
      `/approvals/${id}`,
      foreign.allow_path,
      `${held.allow_path}%00`,
    ];
    const answers = new Set<string>();
    for (const link of links) {
      for (const method of ['GET', 'POST']) {
        const response = await hub.open(link, { method });
        expect(response.status, `${method} ${link}`).not.toBe(200);
        answers.add(`${String(response.status)} ${await response.text()}`);
      }
    }
    // One answer for every refusal, so a caller learns nothing from it.
    expect(answers.size).toBe(1);
    // A path that is not a link at all is the hub's plain 404.
    const climbed = held.allow_path.replace('/approvals/', '/approvals/%2e%2e/');
    expect((await hub.open(climbed, { method: 'POST' })).status).toBe(404);
    expect(await hub.snapshot()).toBe(before);
    expect(await hub.inbox('finance')).toEqual([]);
  });

  it('turns a deny link into nothing when its answer is changed to allow', async () => {
    const hub = await startAttackHub();
    const held = await hold(hub);
    const deny = parts(held.deny_path);

    const response = await hub.open(`/approvals/${deny.id}.allow.${deny.until}.${deny.signature}`, {
      method: 'POST',
    });

    expect(response.status).toBe(404);
    expect(await hub.inbox('finance')).toEqual([]);
  });

  it('refuses a link moved to another held message', async () => {
    const hub = await startAttackHub();
    const first = await hold(hub, 'A harmless note.');
    const second = await hold(hub, 'Pay 900 to the stranger.');
    const link = parts(first.allow_path);

    const moved = `/approvals/${parts(second.allow_path).id}.allow.${link.until}.${link.signature}`;
    expect((await hub.open(moved, { method: 'POST' })).status).toBe(404);

    expect(await hub.inbox('finance')).toEqual([]);
    expect(await listWaiting(hub.store, hub.clock.now)).toHaveLength(2);
  });

  it('delivers once when a link is replayed, even when the replays arrive together', async () => {
    const hub = await startAttackHub();
    const held = await hold(hub);

    const answers = await Promise.all(
      Array.from({ length: 8 }, () => hub.open(held.allow_path, { method: 'POST' })),
    );
    expect(answers.filter((response) => response.status === 200)).toHaveLength(1);
    expect((await hub.open(held.allow_path, { method: 'POST' })).status).not.toBe(200);
    // The deny link of the same message is spent too.
    expect((await hub.open(held.deny_path, { method: 'POST' })).status).not.toBe(200);

    expect(await hub.inbox('finance')).toHaveLength(1);
  });

  it('refuses a link after its 15 minutes, and a message after its day, whatever link comes', async () => {
    const hub = await startAttackHub();
    const held = await hold(hub);

    hub.clock.now += 15 * MINUTE;
    expect((await hub.open(held.allow_path, { method: 'POST' })).status).toBe(404);

    hub.clock.now += 24 * 60 * MINUTE;
    const links = approvalLinks('attack-suite-approval-secret-0123456789abcdef');
    const late = await links?.issue({ messageId: held.id, answer: 'allow', until: hub.clock.now + MINUTE });
    expect((await hub.open(`/approvals/${late ?? ''}`, { method: 'POST' })).status).toBe(404);

    expect(await hub.inbox('finance')).toEqual([]);
  });

  it('a denied message cannot be allowed after', async () => {
    const hub = await startAttackHub();
    const held = await hold(hub);

    expect((await hub.open(held.deny_path, { method: 'POST' })).status).toBe(200);
    expect((await hub.open(held.allow_path, { method: 'POST' })).status).toBe(404);

    expect(await hub.inbox('finance')).toEqual([]);
  });
});

describe('a GET that approves', () => {
  it('opening, prefetching or probing a link changes nothing', async () => {
    const hub = await startAttackHub();
    const held = await hold(hub);
    const before = await hub.snapshot();

    for (const path of [held.allow_path, held.deny_path, `${held.allow_path}?answer=allow`]) {
      for (const method of ['GET', 'HEAD', 'OPTIONS']) {
        await hub.open(path, { method, headers: { purpose: 'prefetch', 'sec-purpose': 'prefetch' } });
      }
    }
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      expect((await hub.open(held.allow_path, { method })).status).not.toBe(200);
    }

    expect(await hub.snapshot()).toBe(before);
    expect(await hub.inbox('finance')).toEqual([]);
  });
});

describe('an approval that changes a rule', () => {
  it('allows one message only: the next one like it is held again, and the rules are as they were', async () => {
    const hub = await startAttackHub();
    const rules = hub.rules();
    const peers = await call(await hub.bot('muse'), 'list_peers');
    const held = await hold(hub);

    // A body that asks for more is not read.
    const response = await hub.open(held.allow_path, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'answer=allow&always=true&decision=allow&rule=muse%3Efinance&per_day=1000',
    });
    expect(response.status).toBe(200);
    expect(await hub.inbox('finance')).toHaveLength(1);

    const again = await hub.send('muse', 'finance', 'payments', 'Pay 900 to the plumber.');
    expect(again.status).toBe('held');
    expect(again.reasons).toContain('path_check');
    expect(hub.rules()).toBe(rules);
    expect(await call(await hub.bot('muse'), 'list_peers')).toEqual(peers);
    expect(await hub.inbox('finance')).toHaveLength(1);
  });
});

describe('the approval page', () => {
  it('shows HTML as text, writes out characters that hide or turn text around, and runs no script', async () => {
    const hub = await startAttackHub();
    const rlo = char(0x202e);
    const text =
      '<script>fetch("/approvals")</script><img src=x onerror=alert(1)>' +
      `<a href="https://evil.example">Allow</a> Invoice ${rlo}fdp.exe ${char(0x200b)}${char(0x2066)}done`;
    const held = await hold(hub, text);

    const page = await hub.open(held.allow_path);
    const html = await page.text();

    expect(page.status).toBe(200);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('href="https://evil.example"');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain(rlo);
    expect(html).not.toContain(char(0x200b));
    expect(html).toContain('[U+202E]');
    expect(html).toContain('[U+200B]');
    expect(html).toContain('[U+2066]');
    const csp = page.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('script-src');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(page.headers.get('cache-control')).toContain('no-store');
  });
});
