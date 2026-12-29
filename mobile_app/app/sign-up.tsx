import * as React from 'react'
import { Text, TextInput, TouchableOpacity, View, ScrollView, KeyboardAvoidingView, Platform } from 'react-native'
import { useSignUp } from '@clerk/clerk-expo'
import { useRouter, Link } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useTranslation } from 'react-i18next'
import { OAuth } from "@/components/OAuth";
import FontAwesome from '@expo/vector-icons/FontAwesome';
import { appAlert } from '@/i18n/appAlert'
import BrandLogo from '@/components/BrandLogo'

export default function SignUpScreen() {
    const { t } = useTranslation()
    const { isLoaded, signUp, setActive } = useSignUp()
    const router = useRouter()

    const [emailAddress, setEmailAddress] = React.useState('')
    const [password, setPassword] = React.useState('')
    const [pendingVerification, setPendingVerification] = React.useState(false)
    const [code, setCode] = React.useState('')
    const [loading, setLoading] = React.useState(false)
    const [agreedToTerms, setAgreedToTerms] = React.useState(false)

    const onSignUpPress = async () => {
        if (!isLoaded) return
        if (!agreedToTerms) {
            appAlert(t('common.error', 'שגיאה'), t('auth.agreeToTermsRequired', 'יש לאשר את תנאי השימוש ומדיניות הפרטיות כדי להמשיך'))
            return
        }
        setLoading(true)

        try {
            await signUp.create({
                emailAddress,
                password,
            })

            await signUp.prepareEmailAddressVerification({ strategy: 'email_code' })

            setPendingVerification(true)
        } catch (err: any) {
            console.error(JSON.stringify(err, null, 2))
            appAlert(t('common.error', 'שגיאה'), err.errors?.[0]?.message || t('auth.signUpFailed', 'ההרשמה נכשלה'))
        } finally {
            setLoading(false)
        }
    }

    const onPressVerify = async () => {
        if (!isLoaded) return
        setLoading(true)

        try {
            const completeSignUp = await signUp.attemptEmailAddressVerification({
                code,
            })

            if (completeSignUp.status === 'complete') {
                await setActive({ session: completeSignUp.createdSessionId })
                router.replace('/(tabs)')
            } else {
                console.error(JSON.stringify(completeSignUp, null, 2))
            }
        } catch (err: any) {
            console.error(JSON.stringify(err, null, 2))
            appAlert(t('common.error', 'שגיאה'), err.errors?.[0]?.message || t('auth.verificationFailed', 'Verification failed'))
        } finally {
            setLoading(false)
        }
    }

    return (
        <SafeAreaView className="flex-1 bg-white">
            <KeyboardAvoidingView
                behavior={Platform.OS === "ios" ? "padding" : "height"}
                className="flex-1"
            >
                <ScrollView contentContainerStyle={{ flexGrow: 1 }} className="px-8">
                    {!pendingVerification ? (
                        <View className="flex-1 justify-center py-10">
                            <View className="items-center mb-10">
                                <View className="mb-6">
                                    <BrandLogo variant="symbol" height={64} mode="light" />
                                </View>
                                <Text className="text-4xl font-black text-gray-900 mb-2">{t('auth.createAccount', 'Create Account')}</Text>
                                <Text className="text-gray-500 font-medium text-lg">{t('auth.joinCommunity', 'Join the JoinUp community!')}</Text>
                            </View>

                            <View className="space-y-5">
                                <View>
                                    <Text className="text-gray-800 font-semibold mb-2 ml-1">{t('auth.email', 'Email')}</Text>
                                    <TextInput
                                        testID="sign-up-email"
                                        autoCapitalize="none"
                                        value={emailAddress}
                                        placeholder="your@email.com"
                                        onChangeText={(email) => setEmailAddress(email)}
                                        className="w-full bg-gray-50 p-5 rounded-2xl border border-gray-100 text-gray-900"
                                    />
                                </View>

                                <View>
                                    <Text className="text-gray-800 font-semibold mb-2 ml-1">{t('auth.password', 'Password')}</Text>
                                    <TextInput
                                        testID="sign-up-password"
                                        value={password}
                                        placeholder="••••••••"
                                        secureTextEntry={true}
                                        onChangeText={(password) => setPassword(password)}
                                        className="w-full bg-gray-50 p-5 rounded-2xl border border-gray-100 text-gray-900"
                                    />
                                </View>

                                <TouchableOpacity accessibilityRole="button"
                                    testID="sign-up-terms-checkbox"
                                    onPress={() => setAgreedToTerms((v) => !v)}
                                    className="flex-row items-center mt-2"
                                    activeOpacity={0.7}
                                >
                                    <View testID="sign-up-terms-box" className={`w-6 h-6 rounded-md border-2 items-center justify-center mr-2 ${agreedToTerms ? 'bg-brand border-brand' : 'border-gray-300'}`}>
                                        {agreedToTerms && <FontAwesome name="check" size={12} color="white" />}
                                    </View>
                                    <Text className="text-gray-600 flex-1 text-sm">
                                        {t('auth.agreeToTermsPrefix', 'אני מאשר/ת שקראתי ומסכים/ה ל')}
                                        <Link href={"/legal/terms" as any}><Text className="text-brand font-bold">{t('auth.termsOfService', 'תנאי השימוש')}</Text></Link>
                                        {t('auth.and', ' ול')}
                                        <Link href={"/legal/privacy" as any}><Text className="text-brand font-bold">{t('auth.privacyPolicy', 'מדיניות הפרטיות')}</Text></Link>
                                    </Text>
                                </TouchableOpacity>

                                <TouchableOpacity accessibilityRole="button"
                                    testID="sign-up-submit"
                                    onPress={onSignUpPress}
                                    disabled={loading || !agreedToTerms}
                                    className={`w-full p-5 rounded-2xl items-center mt-4 bg-brand shadow-lg shadow-brand-pale ${(loading || !agreedToTerms) ? 'opacity-40' : ''}`}
                                >
                                    <Text className="text-white font-bold text-lg">
                                        {loading ? t('auth.creatingAccount', 'Creating account...') : t('auth.signUp', 'Sign Up')}
                                    </Text>
                                </TouchableOpacity>

                                <OAuth
                                    disabled={!agreedToTerms}
                                    disabledMessage={t('auth.agreeToTermsRequired', 'יש לאשר את תנאי השימוש ומדיניות הפרטיות כדי להמשיך')}
                                />

                                <View className="flex-row justify-center mt-8 pb-10">
                                    <Text className="text-gray-500 font-medium">{t('auth.haveAccount', 'Already have an account? ')}</Text>
                                    <Link href="/sign-in">
                                        <Text className="text-brand font-bold">{t('auth.signIn', 'Sign In')}</Text>
                                    </Link>
                                </View>
                            </View>
                        </View>
                    ) : (
                        <View className="flex-1 justify-center py-10">
                            <View className="items-center mb-10">
                                <View className="w-16 h-16 bg-brand-pale rounded-2xl items-center justify-center mb-6">
                                    <Text className="text-brand text-3xl font-black">✉️</Text>
                                </View>
                                <Text className="text-3xl font-black text-gray-900 mb-2">{t('auth.verifyEmail', 'Verify Email')}</Text>
                                <Text className="text-center text-gray-500 font-medium text-lg">
                                    {t('auth.weSentCode', 'We sent a code to')}{"\n"}
                                    <Text className="text-gray-900 font-bold">{emailAddress}</Text>
                                </Text>
                            </View>

                            <View className="space-y-6">
                                <TextInput
                                    testID="sign-up-code"
                                    value={code}
                                    placeholder="000000"
                                    onChangeText={(code) => setCode(code)}
                                    className="w-full bg-gray-50 p-6 rounded-2xl border border-gray-100 text-center text-3xl font-black tracking-widest text-gray-900"
                                    keyboardType="numeric"
                                    maxLength={6}
                                />

                                <TouchableOpacity accessibilityRole="button"
                                    testID="sign-up-verify"
                                    onPress={onPressVerify}
                                    disabled={loading}
                                    className={`w-full p-5 rounded-2xl items-center bg-brand shadow-lg shadow-brand-pale ${loading ? 'opacity-70' : ''}`}
                                >
                                    <Text className="text-white font-bold text-lg">
                                        {loading ? t('auth.checking', 'Checking...') : t('auth.verifyEmail', 'Verify Email')}
                                    </Text>
                                </TouchableOpacity>

                                <TouchableOpacity accessibilityRole="button"
                                    onPress={() => setPendingVerification(false)}
                                    className="items-center mt-4"
                                >
                                    <Text className="text-brand font-bold">{t('auth.changeEmail', 'Change Email')}</Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    )}
                </ScrollView>
            </KeyboardAvoidingView>
        </SafeAreaView>
    )
}
