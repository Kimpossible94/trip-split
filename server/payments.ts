import { createHash } from 'node:crypto'

/**
 * 송금 기록 id 목록의 지문. DB 함수 insert_settlement_payment의
 * md5(string_agg(id::text, ',' order by id))와 같은 값이어야 한다 (소문자 uuid는 문자열 순서 = uuid 순서)
 */
export function paymentIdsHash(ids: string[]): string {
  return createHash('md5')
    .update([...ids].map((x) => x.toLowerCase()).sort().join(','))
    .digest('hex')
}
