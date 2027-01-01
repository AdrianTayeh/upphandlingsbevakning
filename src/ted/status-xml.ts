import { SaxesParser } from 'saxes';
import { z } from 'zod';
import type { Tender } from '../tender.ts';

const cac = 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2';
const cbc = 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2';
const ext = 'urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2';
const eformsExt = 'http://data.europa.eu/p27/eforms-ubl-extensions/1';
const efac = 'http://data.europa.eu/p27/eforms-ubl-extension-aggregate-components/1';
const efbc = 'http://data.europa.eu/p27/eforms-ubl-extension-basic-components/1';

interface Element {
  local: string;
  uri: string;
  text: string;
  attributes: Record<string, string>;
  children: Element[];
}

export interface LotDeadline {
  date: string | null;
  time: string | null;
}

export interface NoticeLot {
  id: string;
  deadlines: LotDeadline[];
  applicationDeadlines?: LotDeadline[];
  dps?: 'yes' | 'no' | 'unknown';
}

export interface NoticeResult {
  lotId: string | null;
  outcome: string | null;
  dpsTerminated?: boolean | null;
}

export interface StatusXml {
  lots: NoticeLot[];
  results: NoticeResult[];
  descriptions?: string[];
}

function children(element: Element, uri: string, local: string): Element[] {
  return element.children.filter((child) => child.uri === uri && child.local === local);
}

function one(element: Element, uri: string, local: string): Element | undefined {
  const found = children(element, uri, local);
  if (found.length > 1) throw new Error(`Flera XML-element ${local} där högst ett förväntas.`);
  return found[0];
}

function requiredText(element: Element, uri: string, local: string): string {
  const value = one(element, uri, local)?.text.trim();
  return z.string().min(1).parse(value);
}

function parseTree(xml: string): Element {
  if (Buffer.byteLength(xml, 'utf8') > 3_000_000) throw new Error('TED-XML är större än 3 MB.');
  const parser = new SaxesParser({ xmlns: true });
  const stack: Element[] = [];
  let root: Element | undefined;
  parser.on('doctype', () => { throw new Error('DTD stöds inte i TED-XML.'); });
  parser.on('opentag', (tag) => {
    const node: Element = {
      local: tag.local,
      uri: tag.uri,
      text: '',
      attributes: Object.fromEntries(Object.values(tag.attributes).map((attribute) => [attribute.name, attribute.value])),
      children: [],
    };
    const parent = stack.at(-1);
    if (parent) parent.children.push(node);
    else if (root) throw new Error('TED-XML har flera rotelement.');
    else root = node;
    stack.push(node);
  });
  parser.on('text', (text) => {
    const current = stack.at(-1);
    if (current) current.text += text;
  });
  parser.on('cdata', (text) => {
    const current = stack.at(-1);
    if (current) current.text += text;
  });
  parser.on('closetag', () => { stack.pop(); });
  parser.write(xml).close();
  if (!root) throw new Error('TED-XML saknar rotelement.');
  return root;
}

function deadline(period: Element): LotDeadline {
  const date = one(period, cbc, 'EndDate')?.text.trim() || null;
  const time = one(period, cbc, 'EndTime')?.text.trim() || null;
  if ((date !== null && (!/^\d{4}-\d{2}-\d{2}(?:Z|[+-]\d{2}:\d{2})?$/.test(date)
    || !z.iso.date().safeParse(date.slice(0, 10)).success))
    || (time !== null && !/^\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(time))) {
    throw new Error('Ogiltig frist i TED-XML.');
  }
  return { date, time };
}

export function parseStatusXml(xml: string, tender: Tender): StatusXml {
  const root = parseTree(xml);
  const expectedRoot = tender.noticeType?.startsWith('cn-') ? 'ContractNotice' : 'ContractAwardNotice';
  const rootUri = `urn:oasis:names:specification:ubl:schema:xsd:${expectedRoot}-2`;
  if (root.local !== expectedRoot || root.uri !== rootUri) throw new Error('Oväntad TED-XML-typ.');
  const noticeId = requiredText(root, cbc, 'ID');
  const version = requiredText(root, cbc, 'VersionID');
  const noticeType = requiredText(root, cbc, 'NoticeTypeCode');
  if ((tender.noticeId !== null && noticeId !== tender.noticeId)
    || (tender.noticeVersion !== null && (!/^\d+$/.test(version) || Number(version) !== tender.noticeVersion))
    || noticeType !== tender.noticeType) {
    throw new Error(`TED-XML stämmer inte med sparad annons ${tender.publicationNumber}.`);
  }

  const projectDescriptions = (parent: Element): string[] => children(parent, cac, 'ProcurementProject')
    .flatMap((project) => children(project, cbc, 'Description'))
    .map((item) => item.text.trim())
    .filter((text) => text.length > 0);
  const descriptions = projectDescriptions(root);
  const lots: NoticeLot[] = [];
  for (const lot of children(root, cac, 'ProcurementProjectLot')) {
    const idElement = one(lot, cbc, 'ID');
    const scheme = idElement?.attributes.schemeName;
    if (scheme === 'Lot') {
      descriptions.push(...projectDescriptions(lot));
      const id = requiredText(lot, cbc, 'ID');
      const process = one(lot, cac, 'TenderingProcess');
      const deadlines: LotDeadline[] = [];
      const applicationDeadlines: LotDeadline[] = [];
      let dps: NoticeLot['dps'] = 'unknown';
      if (process) {
        for (const name of ['TenderSubmissionDeadlinePeriod', 'ParticipationRequestReceptionPeriod']) {
          const period = one(process, cac, name);
          if (period) {
            const value = deadline(period);
            deadlines.push(value);
            if (name === 'ParticipationRequestReceptionPeriod') applicationDeadlines.push(value);
          }
        }
        const codes = children(process, cac, 'ContractingSystem')
          .flatMap((system) => children(system, cbc, 'ContractingSystemTypeCode'))
          .filter((code) => code.attributes.listName === 'dps-usage');
        if (codes.length > 1) throw new Error('Flera DPS-koder för samma del i TED-XML.');
        const value = codes[0]?.text.trim();
        if (value === 'dps-list' || value === 'dps-nlist') dps = 'yes';
        else if (value === 'none') dps = 'no';
      }
      lots.push({ id, deadlines, applicationDeadlines, dps });
    } else if (scheme !== 'LotsGroup' && scheme !== 'Part') {
      throw new Error('Delupphandlingens ID-typ saknas eller är okänd i TED-XML.');
    }
  }

  const results: NoticeResult[] = [];
  for (const extensions of children(root, ext, 'UBLExtensions')) {
    for (const extension of children(extensions, ext, 'UBLExtension')) {
      const content = one(extension, ext, 'ExtensionContent');
      if (!content) continue;
      const eforms = one(content, eformsExt, 'EformsExtension');
      if (!eforms) continue;
      const noticeResult = one(eforms, efac, 'NoticeResult');
      if (!noticeResult) continue;
      for (const lotResult of children(noticeResult, efac, 'LotResult')) {
        const tenderLot = one(lotResult, efac, 'TenderLot');
        const termination = one(lotResult, efbc, 'DPSTerminationIndicator')?.text.trim();
        if (termination !== undefined && termination !== 'true' && termination !== 'false') {
          throw new Error('Ogiltigt DPS-avslut i TED-XML.');
        }
        results.push({
          lotId: tenderLot ? one(tenderLot, cbc, 'ID')?.text.trim() || null : null,
          outcome: one(lotResult, cbc, 'TenderResultCode')?.text.trim() || null,
          dpsTerminated: termination === undefined ? null : termination === 'true',
        });
      }
    }
  }
  if (new Set(lots.map((lot) => lot.id)).size !== lots.length) {
    throw new Error('TED-XML innehåller flera delar med samma ID.');
  }
  return { lots, results, descriptions: [...new Set(descriptions)] };
}
