export const nativeCreate: unknown = Object.create
export const nativeGet: unknown = Reflect.get

export const onePasswordCreate = () =>
  async function create(request?: { publicKey?: { hints?: unknown } }) {
    void request?.publicKey?.hints
    return null
  }

export const otherCreate = () => async () => null
