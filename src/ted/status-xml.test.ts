import { describe, expect, it } from 'vitest';
import type { Tender } from '../tender.ts';
import { parseStatusXml } from './status-xml.ts';

const tender = (noticeType: string): Tender => ({
  source: 'ted', procedureId: 'procedure', publicationNumber: '1-2027', publicationDate: '2027-01-01Z',
  noticeId: 'notice-id', noticeVersion: 1, previousNoticeReference: null, changeReason: null,
  formType: null, noticeType, title: null, buyerNames: null, buyerCountries: null, cpvCodes: null,
  deadlineDates: null, deadlineTimes: null, applicationDeadlineDates: null, applicationDeadlineTimes: null,
  noticeLinks: null,
});
const xml = (root: string, noticeType: string, content: string) => `<?xml version="1.0"?>
<x:${root} xmlns:x="urn:oasis:names:specification:ubl:schema:xsd:${root}-2"
 xmlns:a="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
 xmlns:b="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
 xmlns:e="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2"
 xmlns:f="http://data.europa.eu/p27/eforms-ubl-extensions/1"
 xmlns:g="http://data.europa.eu/p27/eforms-ubl-extension-aggregate-components/1">
 <b:ID>notice-id</b:ID><b:VersionID>01</b:VersionID><b:NoticeTypeCode>${noticeType}</b:NoticeTypeCode>
 ${content}
</x:${root}>`;
const lot = (id: string, period: string) => `<a:ProcurementProjectLot><b:ID schemeName="Lot">${id}</b:ID>
 <a:TenderingProcess>${period}</a:TenderingProcess></a:ProcurementProjectLot>`;

describe('parseStatusXml', () => {
  it('reads procedure and lot descriptions without using unrelated description fields', () => {
    const data = xml('ContractNotice', 'cn-standard', `
      <a:ProcurementProject><b:Description>Procedurbeskrivning</b:Description></a:ProcurementProject>
      <a:ProcurementProjectLot><b:ID schemeName="Lot">LOT-0001</b:ID>
        <a:ProcurementProject><b:Description>Delbeskrivning</b:Description></a:ProcurementProject>
        <a:TenderingTerms><b:Description>Inte en projektbeskrivning</b:Description></a:TenderingTerms>
      </a:ProcurementProjectLot>`);
    expect(parseStatusXml(data, tender('cn-standard')).descriptions).toEqual(['Procedurbeskrivning', 'Delbeskrivning']);
  });
  it('associates application and tender deadlines with their XML lot, not other EndDate fields', () => {
    const data = xml('ContractNotice', 'cn-standard',
      lot('LOT-0001', '<a:TenderSubmissionDeadlinePeriod><b:EndDate>2027-01-12Z</b:EndDate><b:EndTime>12:00:00Z</b:EndTime></a:TenderSubmissionDeadlinePeriod>')
      + lot('LOT-0002', '<a:ParticipationRequestReceptionPeriod><b:EndDate>2027-02-01+01:00</b:EndDate></a:ParticipationRequestReceptionPeriod><a:OtherPeriod><b:EndDate>2030-01-01Z</b:EndDate></a:OtherPeriod>'));
    expect(parseStatusXml(data, tender('cn-standard')).lots).toEqual([
      { id: 'LOT-0001', deadlines: [{ date: '2027-01-12Z', time: '12:00:00Z' }], applicationDeadlines: [], dps: 'unknown' },
      { id: 'LOT-0002', deadlines: [{ date: '2027-02-01+01:00', time: null }], applicationDeadlines: [{ date: '2027-02-01+01:00', time: null }], dps: 'unknown' },
    ]);
  });

  it('associates each result with the referenced lot and outcome', () => {
    const data = xml('ContractAwardNotice', 'can-standard', `<e:UBLExtensions><e:UBLExtension><e:ExtensionContent>
      <f:EformsExtension><g:NoticeResult>
        <g:LotResult><b:TenderResultCode>selec-w</b:TenderResultCode><g:TenderLot><b:ID>LOT-0001</b:ID></g:TenderLot></g:LotResult>
        <g:LotResult><b:TenderResultCode>open-nw</b:TenderResultCode><g:TenderLot><b:ID>LOT-0002</b:ID></g:TenderLot></g:LotResult>
      </g:NoticeResult></f:EformsExtension></e:ExtensionContent></e:UBLExtension></e:UBLExtensions>`);
    expect(parseStatusXml(data, tender('can-standard')).results).toEqual([
      { lotId: 'LOT-0001', outcome: 'selec-w', dpsTerminated: null },
      { lotId: 'LOT-0002', outcome: 'open-nw', dpsTerminated: null },
    ]);
  });

  it('rejects mismatched identity, DTD, and ambiguous lot data', () => {
    const data = xml('ContractNotice', 'cn-standard', lot('LOT-0000', ''));
    expect(() => parseStatusXml(data, { ...tender('cn-standard'), noticeId: 'another-id' })).toThrow('stämmer inte');
    expect(() => parseStatusXml(data.replace('<?xml version="1.0"?>', '<!DOCTYPE x>'), tender('cn-standard'))).toThrow('DTD');
    expect(() => parseStatusXml(xml('ContractNotice', 'cn-standard', lot('LOT-0000', '') + lot('LOT-0000', '')), tender('cn-standard'))).toThrow('samma ID');
  });

  it('keeps missing deadline dates and result outcomes as uncertain data', () => {
    const competition = xml('ContractNotice', 'cn-standard', lot('LOT-0000',
      '<a:TenderSubmissionDeadlinePeriod><b:EndTime>12:00:00Z</b:EndTime></a:TenderSubmissionDeadlinePeriod>'));
    expect(parseStatusXml(competition, tender('cn-standard')).lots[0]?.deadlines).toEqual([
      { date: null, time: '12:00:00Z' },
    ]);
    const result = xml('ContractAwardNotice', 'can-standard', `<e:UBLExtensions><e:UBLExtension><e:ExtensionContent>
      <f:EformsExtension><g:NoticeResult><g:LotResult>
        <g:TenderLot><b:ID>LOT-0000</b:ID></g:TenderLot>
      </g:LotResult></g:NoticeResult></f:EformsExtension></e:ExtensionContent></e:UBLExtension></e:UBLExtensions>`);
    expect(parseStatusXml(result, tender('can-standard')).results).toEqual([
      { lotId: 'LOT-0000', outcome: null, dpsTerminated: null },
    ]);
  });

  it('distinguishes DPS usage from other system codes and reads termination per result', () => {
    const competition = xml('ContractNotice', 'cn-standard', lot('LOT-0000', `<a:ContractingSystem>
      <b:ContractingSystemTypeCode listName="framework-agreement">none</b:ContractingSystemTypeCode></a:ContractingSystem>
      <a:ContractingSystem>
      <b:ContractingSystemTypeCode listName="dps-usage">dps-list</b:ContractingSystemTypeCode>
    </a:ContractingSystem>`));
    expect(parseStatusXml(competition, tender('cn-standard')).lots[0]?.dps).toBe('yes');
    const result = xml('ContractAwardNotice', 'can-standard', `<e:UBLExtensions><e:UBLExtension><e:ExtensionContent>
      <f:EformsExtension><g:NoticeResult><g:LotResult>
        <b:TenderResultCode>selec-w</b:TenderResultCode>
        <q:DPSTerminationIndicator xmlns:q="http://data.europa.eu/p27/eforms-ubl-extension-basic-components/1">true</q:DPSTerminationIndicator>
        <g:TenderLot><b:ID>LOT-0000</b:ID></g:TenderLot>
      </g:LotResult></g:NoticeResult></f:EformsExtension></e:ExtensionContent></e:UBLExtension></e:UBLExtensions>`);
    expect(parseStatusXml(result, tender('can-standard')).results[0]?.dpsTerminated).toBe(true);
  });
});
