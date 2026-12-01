import {Redirect} from 'expo-router';
// A callback is a navigation hint only; never consume query values or authenticate here.
export default function OAuthReturn(){return <Redirect href="/"/>;}
