// Supabase configuration
const supabaseUrl = 'https://trcabybwspzqvrezowbc.supabase.co';
const supabaseKey = 'sb_publishable_EF_WIB6b1mFu0pPYqUSxMQ_5hhF0BF8';

// Initialize Supabase
const supabase = supabase.createClient(supabaseUrl, supabaseKey);

// WebRTC variables
let peerConnection = null;
let currentRoomId = null;

// STUN servers (free)
const configuration = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' }
    ]
};

const remoteVideo = document.getElementById('remoteVideo');
const statusDiv = document.getElementById('status');

function updateStatus(message, type = '') {
    statusDiv.textContent = message;
    statusDiv.className = 'status ' + type;
    console.log('Status:', message);
}

function createPeerConnection() {
    peerConnection = new RTCPeerConnection(configuration);
    
    // Handle ICE candidates
    peerConnection.onicecandidate = async (event) => {
        if (event.candidate && currentRoomId) {
            await supabase
                .from('ice_candidates')
                .insert({
                    room_id: currentRoomId,
                    candidate: event.candidate
                });
            console.log('ICE candidate sent');
        }
    };
    
    // Handle remote stream
    peerConnection.ontrack = (event) => {
        console.log('Remote track received');
        remoteVideo.srcObject = event.streams[0];
        remoteVideo.style.display = 'block';
        updateStatus('Connected! Receiving video stream.', 'success');
    };
    
    // Handle connection state changes
    peerConnection.onconnectionstatechange = () => {
        console.log('Connection state:', peerConnection.connectionState);
        if (peerConnection.connectionState === 'connected') {
            updateStatus('Connected! Receiving video stream.', 'success');
        } else if (peerConnection.connectionState === 'disconnected' || 
                  peerConnection.connectionState === 'failed') {
            updateStatus('Connection lost. Waiting for new stream...', 'error');
            disconnect();
            startListening();
        }
    };
    
    console.log('Peer connection created');
}

async function connectToRoom(roomId) {
    currentRoomId = roomId;
    updateStatus('Connecting to camera stream...', 'info');
    console.log('Connecting to room:', roomId);
    
    try {
        // Create peer connection
        createPeerConnection();
        
        // Check if room exists and get offer
        const { data: roomData, error } = await supabase
            .from('rooms')
            .select('offer')
            .eq('id', roomId)
            .single();
        
        if (error || !roomData || !roomData.offer) {
            throw new Error('Room not found or no active stream');
        }
        
        // Set remote description (offer)
        await peerConnection.setRemoteDescription(roomData.offer);
        console.log('Offer received and set');
        
        // Create and send answer
        const answer = await peerConnection.createAnswer();
        await peerConnection.setLocalDescription(answer);
        
        await supabase
            .from('rooms')
            .update({ answer: answer })
            .eq('id', roomId);
        
        updateStatus('Establishing connection...', 'info');
        console.log('Answer sent to Supabase');
        
        // Listen for ICE candidates
        const iceSubscription = supabase
            .channel(`ice-${roomId}`)
            .on('postgres_changes',
                { event: 'INSERT', schema: 'public', table: 'ice_candidates', filter: `room_id=eq.${roomId}` },
                async (payload) => {
                    const candidate = payload.new;
                    if (candidate && peerConnection.remoteDescription) {
                        await peerConnection.addIceCandidate(candidate);
                        console.log('ICE candidate added');
                    }
                }
            )
            .subscribe();
        
        // Monitor room status
        const roomSubscription = supabase
            .channel(`room-${roomId}`)
            .on('postgres_changes',
                { event: 'DELETE', schema: 'public', table: 'rooms', filter: `id=eq.${roomId}` },
                () => {
                    updateStatus('Stream ended. Waiting for new stream...', 'error');
                    disconnect();
                    startListening();
                }
            )
            .subscribe();
        
    } catch (error) {
        console.error('Error connecting to room:', error);
        updateStatus('Connection failed. Waiting for new stream...', 'error');
        disconnect();
        startListening();
    }
}

function disconnect() {
    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }
    
    if (remoteVideo.srcObject) {
        remoteVideo.srcObject.getTracks().forEach(track => track.stop());
        remoteVideo.srcObject = null;
    }
    
    remoteVideo.style.display = 'none';
    currentRoomId = null;
    
    console.log('Disconnected');
}

function startListening() {
    updateStatus('Waiting for camera stream...', 'info');
    
    // Listen for new rooms being created
    const roomsSubscription = supabase
        .channel('rooms')
        .on('postgres_changes',
            { event: 'INSERT', schema: 'public', table: 'rooms' },
            async (payload) => {
                const roomId = payload.new.id;
                const roomData = payload.new;
                
                // Check if room has an offer (means someone is sharing camera)
                if (roomData && roomData.offer && !currentRoomId) {
                    console.log('Found active room:', roomId);
                    await connectToRoom(roomId);
                }
            }
        )
        .subscribe();
}

// Auto-start listening when page loads
window.addEventListener('load', () => {
    startListening();
});

// Cleanup on page unload
window.addEventListener('beforeunload', () => {
    disconnect();
});

console.log('Viewer page loaded');
