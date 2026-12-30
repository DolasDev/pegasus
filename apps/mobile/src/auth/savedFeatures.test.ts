import AsyncStorage from '@react-native-async-storage/async-storage'
import { clearSavedFeatures, readSavedFeatures, saveFeatures } from './savedFeatures'

const store = new Map<string, string>()
const user = { sub: 'u1', tenantId: 't1' }

beforeEach(() => {
  store.clear()
  ;(AsyncStorage.getItem as jest.Mock).mockImplementation(async (k: string) => store.get(k) ?? null)
  ;(AsyncStorage.setItem as jest.Mock).mockImplementation(async (k: string, v: string) => {
    store.set(k, v)
  })
  ;(AsyncStorage.removeItem as jest.Mock).mockImplementation(async (k: string) => {
    store.delete(k)
  })
})

describe('saved features', () => {
  it('gives back the last answer for the same user', async () => {
    expect(await readSavedFeatures(user)).toBeNull()
    await saveFeatures(user, ['driver.trips'])
    await saveFeatures(user, ['driver.trips', 'labor.mine'])
    expect(await readSavedFeatures(user)).toEqual(['driver.trips', 'labor.mine'])
  })

  it("never gives one user another's answer, in this or another tenant", async () => {
    await saveFeatures(user, ['driver.trips'])
    expect(await readSavedFeatures({ sub: 'u2', tenantId: 't1' })).toBeNull()
    expect(await readSavedFeatures({ sub: 'u1', tenantId: 't2' })).toBeNull()
  })

  it('forgets the answer when cleared', async () => {
    await saveFeatures(user, ['driver.trips'])
    await clearSavedFeatures()
    expect(await readSavedFeatures(user)).toBeNull()
  })

  it('reads a corrupt or misshapen record as no answer', async () => {
    await saveFeatures(user, ['driver.trips'])
    const [key] = [...store.keys()]
    for (const bad of ['{', 'null', '{"sub":"u1","tenantId":"t1","features":"driver.trips"}']) {
      store.set(key!, bad)
      expect(await readSavedFeatures(user)).toBeNull()
    }
  })

  it('never throws when storage fails', async () => {
    const boom = () => Promise.reject(new Error('disk full'))
    ;(AsyncStorage.getItem as jest.Mock).mockImplementation(boom)
    ;(AsyncStorage.setItem as jest.Mock).mockImplementation(boom)
    ;(AsyncStorage.removeItem as jest.Mock).mockImplementation(boom)
    await expect(saveFeatures(user, [])).resolves.toBeUndefined()
    await expect(clearSavedFeatures()).resolves.toBeUndefined()
    await expect(readSavedFeatures(user)).resolves.toBeNull()
  })
})
