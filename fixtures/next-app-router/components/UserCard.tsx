interface UserCardProps {
  name: string
}

export function UserCard({ name }: UserCardProps) {
  return <div className="card">{name}</div>
}
