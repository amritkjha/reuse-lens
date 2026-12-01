import { Button } from '@acme/ui'
import { Button as SharedButton } from '@shared/Button'
import { missing } from '@shared/does-not-exist'
import './page.css'

export default function Page() {
  return (
    <div>
      web <Button label="a" /> <SharedButton label="b" /> {missing}
    </div>
  )
}
