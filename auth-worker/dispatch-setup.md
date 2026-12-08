# 통합 관제 계정 설정

Cloudflare의 `smart-ems-auth` Worker에 다음 두 값을 **Secret**으로 등록합니다.

- `DISPATCH_SIGNING_KEY`에는 최소 32바이트의 무작위 키를 등록합니다.
- `DISPATCH_ACCOUNTS`에는 로그인 ID를 키로, `station` 및 `password`를 값으로 하는 JSON을 등록합니다. 로그인 ID는 소문자로 정규화됩니다.

```json
{
  "fec1119": {"station": "integrated", "password": "<기존 관제 비밀번호>"},
  "화성구급": {"station": "hwaseong", "password": "<별도 비밀번호>"},
  "기흥구급": {"station": "giheung", "password": "<별도 비밀번호>"},
  "평택1구급": {"station": "pyeongtaek1", "password": "<별도 비밀번호>"},
  "평택2구급": {"station": "pyeongtaek2", "password": "<별도 비밀번호>"},
  "평택3구급": {"station": "pyeongtaek3", "password": "<별도 비밀번호>"},
  "천안구급": {"station": "cheonan", "password": "<별도 비밀번호>"},
  "온양구급": {"station": "onyang", "password": "<별도 비밀번호>"}
}
```

기존 공용 계정으로 로그인하면 화성소방대가 기본 선택되며 일곱 소방대에서 선택할 수 있습니다. 사업장별 전용 계정은 등록된 사업장에 연결됩니다. 운영 Secret을 편집할 때 이미 등록된 계정과 비밀번호를 새 JSON에 포함하세요. 비밀번호와 서명 키는 저장소에 넣지 않습니다.

현장은 출동 시작 후 증상, 바이탈, 진행 상태와 병원 섭외 결과를 공유합니다. 통합 계정은 전체 출동을 조회합니다. 진행 중 데이터는 Worker 메모리에만 보관하며, 종료하거나 마지막 업데이트에서 8시간이 지나면 삭제됩니다. Worker 재시작 시 연결된 현장은 재연결 후 현재 출동을 다시 보냅니다. 브라우저를 닫기 전에 출동을 종료해 주세요.
