export interface User {
  id: number
  name: string
}

export function listUsers(): User[] {
  return [{ id: 1, name: 'Ada' }]
}
