import React, { Component } from 'react'
import { connect } from 'react-redux'

class UserList extends Component {
  render() {
    const { users, onSelect } = this.props
    return (
      <ul>
        {users.map((u) => (
          <li key={u.id} onClick={() => onSelect(u)}>
            {this.props.label}
            {u.name}
          </li>
        ))}
      </ul>
    )
  }
}

const mapState = (state) => ({ users: state.users })

export default connect(mapState)(UserList)
